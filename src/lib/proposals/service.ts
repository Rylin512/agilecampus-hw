import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateText } from "ai";
import { z } from "zod";
import { db } from "@/db";
import {
  aiProposals,
  dmGroupMembers,
  dmGroups,
  projects,
  resourceUsages,
  skills,
  tasks,
  teamMembers,
  users,
} from "@/db/schema";
import { getProjectForUser } from "@/lib/project";
import { createTask, updateTask } from "@/lib/task";
import { applyTaskSuccessorDelta } from "@/lib/task";
import { endResourceUsage } from "@/lib/resource";
import { createSkill } from "@/lib/skill";
import {
  appendSkillToProjectFile,
  resolveSkillArchiveTargets,
  rollbackProjectSkillFile,
  type SkillFileWriteRecord,
} from "@/lib/library/project-skill";
import { AppError, ForbiddenError } from "@/lib/errors";
import { getModel } from "@/lib/agent/model";
import {
  matchGroupForProject,
  resolveProposalProjectId,
  serializeProposalRow,
} from "./bridge";
import { runGuardrail } from "./guardrail";
import { broadcastProject } from "./events";
import { emitProposalWebhook } from "./outbound-webhook";
import { reviewProposalWithPangu } from "./pangu-guardian";
import {
  DRAFT_PARENT_TASK_ID,
  type DecideProposalInput,
  type DecideProposalResponse,
  type PanguAuditStatus,
  type ProposalBeforeSnapshot,
  type ProposalOperation,
  type ProposalView,
  type SubmitProposalInput,
} from "./types";

const WRITE_ROLES = new Set(["admin", "student"]);

function conflict(message: string): AppError {
  return Object.assign(new AppError(message), { code: "PROPOSAL_CONFLICT" });
}

async function hydrateRows(
  rows: (typeof aiProposals.$inferSelect)[],
): Promise<ProposalView[]> {
  if (rows.length === 0) return [];
  const userIds = [...new Set(rows.map((r) => r.actorId))];
  const projectIds = [...new Set(rows.map((r) => r.projectId))];
  const skillProjectIds = [
    ...new Set(
      rows
        .filter((r) =>
          Array.isArray(r.operationsJson) &&
          (r.operationsJson as ProposalOperation[]).some((op) => op.kind === "create_skill_draft"),
        )
        .map((r) => r.projectId),
    ),
  ];
  const [userRows, projectRows, archiveTargets] = await Promise.all([
    userIds.length
      ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
      : Promise.resolve([]),
    projectIds.length
      ? db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, projectIds))
      : Promise.resolve([]),
    skillProjectIds.length
      ? resolveSkillArchiveTargets(skillProjectIds)
      : Promise.resolve(new Map<string, string>()),
  ]);
  const userMap = new Map(userRows.map((u) => [u.id, u.name]));
  const projectMap = new Map(projectRows.map((p) => [p.id, p.name]));
  return rows.map((row) => {
    const hasSkillDraft =
      Array.isArray(row.operationsJson) &&
      (row.operationsJson as ProposalOperation[]).some((op) => op.kind === "create_skill_draft");
    return serializeProposalRow(row, {
      actorName: userMap.get(row.actorId),
      projectName: projectMap.get(row.projectId),
      skillArchiveTarget: hasSkillDraft ? (archiveTargets.get(row.projectId) ?? null) : null,
    });
  });
}

async function getProposalView(proposalId: string): Promise<ProposalView | null> {
  const [row] = await db.select().from(aiProposals).where(eq(aiProposals.id, proposalId));
  if (!row) return null;
  return (await hydrateRows([row]))[0] ?? null;
}

/** 读取单条提案（校验项目访问权限，供幽灵详情页与 GET /api/proposals/[proposalId] 使用） */
export async function getProposalForUser(
  actorId: string,
  proposalId: string,
): Promise<ProposalView | null> {
  const [row] = await db.select().from(aiProposals).where(eq(aiProposals.id, proposalId));
  if (!row) return null;
  const access = await getProjectForUser(actorId, row.projectId);
  if (!access) throw new ForbiddenError();
  return (await hydrateRows([row]))[0] ?? null;
}

/** 编辑待审幽灵提案内容（或一键恢复 AI 原始方案），并立即重跑 6 维护栏与广播 SSE */
export async function updateProposalDraft(
  actorId: string,
  proposalId: string,
  input: {
    title?: string;
    operations?: ProposalOperation[];
    resetToOriginal?: boolean;
  },
): Promise<ProposalView> {
  const [proposal] = await db.select().from(aiProposals).where(eq(aiProposals.id, proposalId));
  if (!proposal) throw new AppError("提案不存在");
  const access = await getProjectForUser(actorId, proposal.projectId);
  if (!access) throw new ForbiddenError();
  if (!WRITE_ROLES.has(access.role)) throw new ForbiddenError("当前角色没有编辑提案权限");
  if (proposal.status !== "pending") throw conflict("只有待审状态的提案可以编辑");

  if (input.resetToOriginal) {
    const originalOps = (
      Array.isArray(proposal.originalOperationsJson)
        ? proposal.originalOperationsJson
        : proposal.operationsJson
    ) as ProposalOperation[];
    const refreshedOps = await refreshOperationsOptimisticLock(proposal.projectId, originalOps);
    const report = await runGuardrail({
      actorId,
      projectId: proposal.projectId,
      operations: refreshedOps,
    });
    await db
      .update(aiProposals)
      .set({
        operationsJson: refreshedOps,
        originalOperationsJson: null,
        guardrailReportJson: report,
      })
      .where(and(eq(aiProposals.id, proposalId), eq(aiProposals.status, "pending")));
    const view = (await getProposalView(proposalId))!;
    broadcastProject(proposal.projectId, { type: "proposal.updated", proposal: view });
    return view;
  }

  const nextOps = input.operations;
  if (!Array.isArray(nextOps) || nextOps.length === 0) {
    throw new AppError("提案至少需要包含一项变更操作");
  }
  const nextTitle = input.title?.trim() ? input.title.trim().slice(0, 120) : proposal.title;
  const originalBackup = proposal.originalOperationsJson ?? proposal.operationsJson;
  const report = await runGuardrail({
    actorId,
    projectId: proposal.projectId,
    operations: nextOps,
  });

  await db
    .update(aiProposals)
    .set({
      title: nextTitle,
      operationsJson: nextOps,
      originalOperationsJson: originalBackup,
      guardrailReportJson: report,
    })
    .where(and(eq(aiProposals.id, proposalId), eq(aiProposals.status, "pending")));

  const view = (await getProposalView(proposalId))!;
  broadcastProject(proposal.projectId, { type: "proposal.updated", proposal: view });
  return view;
}

export async function listProjectProposals(
  actorId: string,
  projectId: string,
): Promise<ProposalView[]> {
  const access = await getProjectForUser(actorId, projectId);
  if (!access) throw new ForbiddenError();
  const rows = await db
    .select()
    .from(aiProposals)
    .where(eq(aiProposals.projectId, projectId))
    .orderBy(desc(aiProposals.createdAt));
  return hydrateRows(rows);
}

/**
 * 群聊确认卡读侧：直接命中 groupId 的提案 + 按契约兜底合并的 groupId=null 待拍板提案。
 */
export async function listGroupProposals(
  actorId: string,
  groupId: string,
): Promise<ProposalView[]> {
  const [group] = await db
    .select({ id: dmGroups.id })
    .from(dmGroups)
    .where(eq(dmGroups.id, groupId));
  if (!group) throw new AppError("群聊不存在或已解散");
  const memberRows = await db
    .select({ userId: dmGroupMembers.userId })
    .from(dmGroupMembers)
    .where(eq(dmGroupMembers.groupId, groupId));
  if (!memberRows.some((row) => row.userId === actorId)) {
    throw new ForbiddenError("你已不在该群聊中");
  }
  const direct = await db
    .select()
    .from(aiProposals)
    .where(eq(aiProposals.groupId, groupId))
    .orderBy(desc(aiProposals.createdAt));

  const memberIds = memberRows.map((m) => m.userId);
  const teamRows = memberIds.length
    ? await db
        .select({ teamId: teamMembers.teamId })
        .from(teamMembers)
        .where(inArray(teamMembers.userId, memberIds))
    : [];
  const teamIds = [...new Set(teamRows.map((r) => r.teamId))];

  const candidateProjects = teamIds.length
    ? await db
        .select({ id: projects.id, teamId: projects.teamId })
        .from(projects)
        .where(and(eq(projects.status, "active"), inArray(projects.teamId, teamIds)))
    : await db
        .select({ id: projects.id, teamId: projects.teamId })
        .from(projects)
        .innerJoin(teamMembers, eq(projects.teamId, teamMembers.teamId))
        .where(and(eq(projects.status, "active"), eq(teamMembers.userId, actorId)));

  const accessible: string[] = [];
  for (const project of candidateProjects) {
    const access = await getProjectForUser(actorId, project.id).catch(() => null);
    if (access) accessible.push(project.id);
  }

  const fallback = accessible.length
    ? await db
        .select()
        .from(aiProposals)
        .where(
          and(
            inArray(aiProposals.projectId, accessible),
            isNull(aiProposals.groupId),
            eq(aiProposals.status, "pending"),
          ),
        )
        .orderBy(desc(aiProposals.createdAt))
    : [];

  const merged = new Map<string, typeof direct[number]>();
  for (const row of [...direct, ...fallback]) merged.set(row.id, row);
  return hydrateRows(
    [...merged.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
  );
}

/** 供成员 B / 内部守护统一提交；写库前自动跑 6 维护栏。 */
export async function submitProposal(input: SubmitProposalInput): Promise<ProposalView> {
  const projectId = await resolveProposalProjectId(input);
  const access = await getProjectForUser(input.actorId, projectId);
  if (!access) throw new ForbiddenError();
  const groupId =
    input.groupId !== undefined
      ? input.groupId
      : await matchGroupForProject(input.actorId, projectId);

  const guardrailReport =
    input.guardrailReport ??
    (await runGuardrail({
      actorId: input.actorId,
      projectId,
      operations: input.operations,
    }));

  const panguAuditStatus: PanguAuditStatus =
    input.panguAuditStatus ?? (input.source === "mcp_external" ? "pending" : "approved");
  const [inserted] = await db
    .insert(aiProposals)
    .values({
      projectId,
      groupId,
      sourceMessageId: input.sourceMessageId ?? null,
      source: input.source,
      agentLabel: input.agentLabel,
      triggerEvent: input.triggerEvent,
      triggerTaskId: input.triggerTaskId ?? null,
      actorId: input.actorId,
      status: "pending",
      title: input.title,
      reasoning: input.reasoning ?? "",
      panguAuditStatus,
      panguAuditNote: input.panguAuditNote ?? null,
      operationsJson: input.operations,
      guardrailReportJson: guardrailReport,
    })
    .returning();
  const view = (await getProposalView(inserted.id))!;
  broadcastProject(projectId, { type: "proposal.created", proposal: view });
  emitProposalWebhook("proposal.created", view);
  if (panguAuditStatus === "pending") {
    void reviewProposalWithPangu(inserted.id).catch(() => {});
  }
  return view;
}

async function captureSnapshot(
  projectId: string,
  operations: ProposalOperation[],
): Promise<ProposalBeforeSnapshot> {
  const ids = new Set<string>();
  for (const op of operations) {
    if (op.kind === "update_task" || op.kind === "upload_attachment") ids.add(op.taskId);
    if (op.kind === "edit_links" && op.predecessorId !== DRAFT_PARENT_TASK_ID) {
      ids.add(op.predecessorId);
    }
  }
  const rows = ids.size
    ? await db
        .select({
          id: tasks.id,
          title: tasks.title,
          status: tasks.status,
          priority: tasks.priority,
          startDate: tasks.startDate,
          dueDate: tasks.dueDate,
          assigneeId: tasks.assigneeId,
          milestoneId: tasks.milestoneId,
          completionNote: tasks.completionNote,
        })
        .from(tasks)
        .where(and(eq(tasks.projectId, projectId), inArray(tasks.id, [...ids])))
    : [];
  return {
    capturedAt: new Date().toISOString(),
    tasks: rows.map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      priority: row.priority,
      startDate: row.startDate,
      dueDate: row.dueDate,
      assigneeId: row.assigneeId,
      milestoneId: row.milestoneId,
      completionNote: row.completionNote,
    })),
  };
}

async function restoreSnapshot(
  projectId: string,
  snapshot: ProposalBeforeSnapshot | null,
  createdTaskIds: string[],
  createdSkillIds: string[] = [],
): Promise<void> {
  if (createdSkillIds.length) {
    await db.delete(skills).where(inArray(skills.id, createdSkillIds));
  }
  if (createdTaskIds.length) {
    // 先删后建：同一批里父任务可能先建、子任务后建，倒序删除避免父级外键先被删
    await db.delete(tasks).where(inArray(tasks.id, [...createdTaskIds].reverse()));
  }
  if (!snapshot) return;
  for (const task of snapshot.tasks) {
    await db
      .update(tasks)
      .set({
        title: task.title,
        status: task.status,
        priority: task.priority,
        startDate: task.startDate,
        dueDate: task.dueDate,
        assigneeId: task.assigneeId,
        milestoneId: task.milestoneId,
        completionNote: task.completionNote,
        updatedAt: sql`now()`,
      })
      .where(and(eq(tasks.id, task.id), eq(tasks.projectId, projectId)));
  }
}

async function applyOperations(
  actorId: string,
  projectId: string,
  proposalId: string,
  operations: ProposalOperation[],
  createdTaskIds: string[],
  createdSkillIds: string[],
  skillFileWrites: SkillFileWriteRecord[],
): Promise<{
  createdTaskIds: string[];
  createdSkillIds: string[];
  skillFileWrites: SkillFileWriteRecord[];
}> {
  await db.transaction(async (tx) => {
    for (const op of operations) {
      switch (op.kind) {
        case "update_task": {
          const [current] = await tx
            .select({ id: tasks.id, updatedAt: tasks.updatedAt })
            .from(tasks)
            .where(eq(tasks.id, op.taskId))
            .for("update");
          if (!current) throw new AppError("任务不存在");
          if (
            op.expectedUpdatedAt &&
            current.updatedAt.toISOString() !== op.expectedUpdatedAt
          ) {
            throw conflict(`任务「${op.taskTitle}」已被他人修改，请重新生成提案`);
          }
          const patch = { ...op.patch };
          delete (patch as { assigneeName?: string | null }).assigneeName;
          await updateTask(actorId, op.taskId, patch, { tx, origin: "proposal" });
          break;
        }
        case "create_task": {
          const created = await createTask(
            actorId,
            projectId,
            {
              title: op.title,
              description: op.description ?? undefined,
              assigneeId: op.assigneeId ?? undefined,
              startDate: op.startDate ?? undefined,
              dueDate: op.dueDate ?? undefined,
              milestoneId: op.milestoneId ?? undefined,
              priority: op.priority,
            },
            { tx },
          );
          createdTaskIds.push(created.id);
          if (op.status && op.status !== "todo") {
            await updateTask(actorId, created.id, { status: op.status }, { tx, origin: "proposal" });
          }
          break;
        }
        case "create_subtask": {
          const resolvedParentId =
            op.parentTaskId === DRAFT_PARENT_TASK_ID ? createdTaskIds[0] : op.parentTaskId;
          if (!resolvedParentId) throw new AppError("缺少有效的父任务");
          const created = await createTask(
            actorId,
            projectId,
            {
              title: op.title,
              assigneeId: op.assigneeId ?? undefined,
              dueDate: op.dueDate ?? undefined,
              priority: op.priority,
              parentTaskId: resolvedParentId,
            },
            { tx },
          );
          createdTaskIds.push(created.id);
          break;
        }
        case "edit_links":
        case "end_resource":
          // 非任务表操作放到事务之后执行；先保留顺序集合
          break;
        case "upload_attachment":
          throw new AppError("提案附件落库暂未启用，请先下载附件后手工上传");
        case "create_skill_draft":
          // Skill 不在任务事务里，和依赖/资源一样放到事务后执行
          break;
      }
    }
  });

  for (let opIndex = 0; opIndex < operations.length; opIndex++) {
    const op = operations[opIndex];
    if (op.kind === "edit_links") {
      const resolveId = (id: string) =>
        id === DRAFT_PARENT_TASK_ID ? (createdTaskIds[0] ?? id) : id;
      const predId = resolveId(op.predecessorId);
      const addIds = op.add.map(resolveId);
      const removeIds = op.remove.map(resolveId);
      await applyTaskSuccessorDelta(
        actorId,
        predId,
        { add: addIds, remove: removeIds },
        { projectId },
      );
    }
    if (op.kind === "end_resource") {
      await endResourceUsage(actorId, op.usageId);
    }
    if (op.kind === "create_skill_draft") {
      const skill = await createSkill(
        actorId,
        {
          name: op.name,
          description: op.description,
          instructions: op.instructions,
        },
        { source: "agent", origin: "agilecampus" },
      );
      createdSkillIds.push(skill.id);
      const written = await appendSkillToProjectFile({
        projectId,
        actorId,
        proposalId,
        opIndex,
        name: op.name,
        description: op.description,
        instructions: op.instructions,
      });
      skillFileWrites.push(written);
    }
  }
  return { createdTaskIds, createdSkillIds, skillFileWrites };
}

async function rollbackAppliedOperations(
  actorId: string,
  projectId: string,
  operations: ProposalOperation[],
  snapshot: ProposalBeforeSnapshot | null,
  createdTaskIds: string[],
  createdSkillIds: string[],
  skillFileWrites: SkillFileWriteRecord[] = [],
) {
  for (const op of operations) {
    if (op.kind === "edit_links") {
      // 涉及新建草稿任务的边会随下方 restoreSnapshot 删除新建任务而自动级联清除
      if (
        op.predecessorId === DRAFT_PARENT_TASK_ID ||
        op.add.includes(DRAFT_PARENT_TASK_ID) ||
        op.remove.includes(DRAFT_PARENT_TASK_ID)
      ) {
        continue;
      }
      await applyTaskSuccessorDelta(
        actorId,
        op.predecessorId,
        { add: op.remove, remove: op.add },
        { projectId },
      ).catch(() => {});
    }
    if (op.kind === "end_resource") {
      await db
        .update(resourceUsages)
        .set({ endTime: null })
        .where(eq(resourceUsages.id, op.usageId))
        .catch(() => {});
    }
  }
  for (const write of [...skillFileWrites].reverse()) {
    await rollbackProjectSkillFile({
      actorId,
      itemId: write.itemId,
      rollbackToVersion: write.rollbackToVersion,
      appendedVersion: write.appendedVersion,
    }).catch(() => {});
  }
  await restoreSnapshot(projectId, snapshot, createdTaskIds, createdSkillIds);
}

/** 回滚还原任务后刷新 update_task 的乐观锁基线，避免再次采纳时被旧 updatedAt 误拦截 */
async function refreshOperationsOptimisticLock(
  projectId: string,
  operations: ProposalOperation[],
): Promise<ProposalOperation[]> {
  const updateTaskIds = [
    ...new Set(
      operations
        .filter(
          (op): op is Extract<ProposalOperation, { kind: "update_task" }> =>
            op.kind === "update_task",
        )
        .filter((op) => Boolean(op.expectedUpdatedAt))
        .map((op) => op.taskId),
    ),
  ];
  if (updateTaskIds.length === 0) return operations;

  const rows = await db
    .select({ id: tasks.id, updatedAt: tasks.updatedAt })
    .from(tasks)
    .where(and(eq(tasks.projectId, projectId), inArray(tasks.id, updateTaskIds)));
  const updatedAtMap = new Map(rows.map((r) => [r.id, r.updatedAt.toISOString()]));

  return operations.map((op) => {
    if (op.kind !== "update_task" || !op.expectedUpdatedAt) return op;
    const latest = updatedAtMap.get(op.taskId);
    return latest ? { ...op, expectedUpdatedAt: latest } : op;
  });
}

const watchDraftSchema = z.object({
  title: z.string().min(1).max(120),
  reasoning: z.string().max(800).optional(),
  operations: z
    .array(
      z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("create_task"),
          title: z.string().min(1).max(120),
          description: z.string().max(1000).optional(),
          priority: z.enum(["low", "medium", "high"]).optional(),
          dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        }),
        z.object({
          kind: z.literal("create_subtask"),
          parentTaskId: z.string().uuid(),
          title: z.string().min(1).max(120),
          priority: z.enum(["low", "medium", "high"]).optional(),
          dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        }),
      ]),
    )
    .min(1)
    .max(3),
});

function parseWatchDraft(text: string) {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const raw = (fenced?.[1] ?? text).trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = watchDraftSchema.safeParse(JSON.parse(raw.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * TOP 1 自治守望：人工延期 / 提交完成审批时，异步生成救火或复核提案。
 *
 * 模型不可用、超时或输出不合法时用确定性规则兜底；整个过程不 throw 给
 * updateTask 的调用方。origin=proposal 的 Bot 落库会直接跳过，防止二次触发。
 */
export async function maybeCreateTaskWatchProposal(input: {
  actorId: string;
  taskId: string;
  triggerEvent: "task.delayed" | "task.approval_requested";
  origin?: "web" | "proposal" | "system";
}): Promise<void> {
  if (input.origin === "proposal" || input.origin === "system") return;
  // 测试库是共享的：默认关掉后台守望写入，专用用例可显式打开。
  if (process.env.NODE_ENV === "test" && process.env.PROPOSAL_WATCH_IN_TEST !== "1") return;
  if (!process.env.HUAWEI_MAAS_API_KEY?.trim()) {
    // 无密钥时仍可保留确定性兜底——但延时/审批本身已经入库，守望提案不是主流程。
  }

  const [task] = await db
    .select({
      id: tasks.id,
      projectId: tasks.projectId,
      title: tasks.title,
      status: tasks.status,
      dueDate: tasks.dueDate,
      parentTaskId: tasks.parentTaskId,
      assigneeId: tasks.assigneeId,
    })
    .from(tasks)
    .where(eq(tasks.id, input.taskId));
  if (!task) return;
  const access = await getProjectForUser(input.actorId, task.projectId).catch(() => null);
  if (!access || (access.role !== "admin" && access.role !== "student")) return;

  const [existing] = await db
    .select({ id: aiProposals.id })
    .from(aiProposals)
    .where(
      and(
        eq(aiProposals.triggerTaskId, task.id),
        eq(aiProposals.triggerEvent, input.triggerEvent),
        eq(aiProposals.status, "pending"),
      ),
    );
  if (existing) return;

  const approval = input.triggerEvent === "task.approval_requested";
  const fallback: z.infer<typeof watchDraftSchema> = approval
    ? {
        title: `复核「${task.title}」的完成申请`,
        reasoning: "任务已提交完成审批，守望 Bot 建议人工复核完成说明与交付物后再通过。",
        operations: [
          {
            kind: "create_task",
            title: `复核完成申请：${task.title}`.slice(0, 120),
            description: "由盘古守望 Bot 根据完成审批自动生成；确认交付物与完成说明后可关闭。",
            priority: "medium",
            dueDate: task.dueDate ?? undefined,
          },
        ],
      }
    : {
        title: `「${task.title}」出现延期，生成跟进方案`,
        reasoning: "检测到任务截止日被人工推迟，建议补一条高风险跟进子任务，避免下游继续被阻塞。",
        operations: [
          {
            kind: "create_subtask",
            parentTaskId: task.id,
            title: `延期风险跟进：${task.title}`.slice(0, 120),
            priority: "high",
            dueDate: task.dueDate ?? undefined,
          },
        ],
      };

  let draft = fallback;
  try {
    const result = await generateText({
      model: getModel(),
      temperature: 0,
      prompt: [
        "你是华为云盘古自治守望 Bot。只根据给出的任务事实，生成一张待人类拍板的救火/复核提案。",
        `输出 JSON：{title,reasoning,operations:[{kind:"create_task"|"create_subtask",...}]}。`,
        "create_subtask 必须使用给定 taskId 作为 parentTaskId；不要编造不存在的 ID 或日期。",
        "延期场景补一个高风险跟进子任务；审批提交场景补一个复核任务。最多 2 个操作。",
        "",
        `taskId=${task.id}`,
        `标题=${task.title}`,
        `状态=${task.status}`,
        `截止日=${task.dueDate ?? "未设置"}`,
        `触发=${input.triggerEvent}`,
      ].join("\n"),
    });
    draft = parseWatchDraft(result.text) ?? fallback;
  } catch {
    draft = fallback;
  }

  await submitProposal({
    actorId: input.actorId,
    projectId: task.projectId,
    triggerTaskId: task.id,
    source: "bot_watch",
    agentLabel: "华为云盘古守望 Bot",
    triggerEvent: input.triggerEvent,
    title: draft.title,
    reasoning: draft.reasoning ?? "",
    operations: draft.operations,
  });
}

export async function decideProposal(
  actorId: string,
  proposalId: string,
  input: DecideProposalInput,
): Promise<DecideProposalResponse> {
  const [proposal] = await db
    .select()
    .from(aiProposals)
    .where(eq(aiProposals.id, proposalId));
  if (!proposal) throw new AppError("提案不存在");
  const access = await getProjectForUser(actorId, proposal.projectId);
  if (!access) throw new ForbiddenError();
  if (!WRITE_ROLES.has(access.role)) throw new ForbiddenError("当前角色没有拍板落库权限");
  const operations = (Array.isArray(proposal.operationsJson)
    ? proposal.operationsJson
    : []) as ProposalOperation[];

  if (input.action === "reject") {
    const [updated] = await db
      .update(aiProposals)
      .set({
        status: "rejected",
        decidedById: actorId,
        decidedChannel: input.channel,
        decidedAt: sql`now()`,
      })
      .where(and(eq(aiProposals.id, proposalId), eq(aiProposals.status, "pending")))
      .returning();
    if (!updated) throw conflict("提案已被处理，请刷新后重试");
    const view = (await getProposalView(proposalId))!;
    broadcastProject(proposal.projectId, { type: "proposal.decided", proposal: view });
    emitProposalWebhook("proposal.decided", view);
    return { proposal: view };
  }

  if (input.action === "rollback") {
    const snapshot = (proposal.beforeSnapshotJson ?? null) as ProposalBeforeSnapshot | null;
    // 先原子抢占为 rolled_back 防止并发重复回滚；业务还原完成后复位回 pending 供重新审阅
    const [updated] = await db
      .update(aiProposals)
      .set({
        status: "rolled_back",
        decidedById: actorId,
        decidedChannel: input.channel,
        decidedAt: sql`now()`,
      })
      .where(and(eq(aiProposals.id, proposalId), eq(aiProposals.status, "committed")))
      .returning();
    if (!updated) throw conflict("只有已落库的提案可以回滚");
    try {
      await rollbackAppliedOperations(
        actorId,
        proposal.projectId,
        operations,
        snapshot,
        snapshot?.createdTaskIds ?? [],
        snapshot?.createdSkillIds ?? [],
        snapshot?.skillFileWrites ?? [],
      );
      const refreshedOps = await refreshOperationsOptimisticLock(proposal.projectId, operations);
      const refreshedReport = await runGuardrail({
        actorId,
        projectId: proposal.projectId,
        operations: refreshedOps,
      });
      await db
        .update(aiProposals)
        .set({
          status: "pending",
          decidedById: null,
          decidedChannel: null,
          decidedAt: null,
          beforeSnapshotJson: null,
          operationsJson: refreshedOps,
          guardrailReportJson: refreshedReport,
        })
        .where(eq(aiProposals.id, proposalId));
    } catch (error) {
      await db
        .update(aiProposals)
        .set({ status: "committed" })
        .where(eq(aiProposals.id, proposalId));
      throw error;
    }
    const view = (await getProposalView(proposalId))!;
    broadcastProject(proposal.projectId, { type: "proposal.updated", proposal: view });
    emitProposalWebhook("proposal.decided", view);
    return { proposal: view };
  }

  // commit：先跑一次决策时护栏（防止提交后事实变化），再用条件更新抢占。
  if (!proposal.guardrailReportJson || proposal.status === "pending") {
    const report = await runGuardrail({
      actorId,
      projectId: proposal.projectId,
      operations,
    });
    if (!report.passed) {
      throw new AppError(
        `护栏未通过：${report.checks
          .filter((check) => check.status === "fail")
          .map((check) => check.detail)
          .join("；")}`,
      );
    }
    await db
      .update(aiProposals)
      .set({ guardrailReportJson: report })
      .where(eq(aiProposals.id, proposalId));
  }

  const [claimed] = await db
    .update(aiProposals)
    .set({
      decidedById: actorId,
      decidedChannel: input.channel,
      decidedAt: sql`now()`,
    })
    .where(
      and(
        eq(aiProposals.id, proposalId),
        eq(aiProposals.status, "pending"),
        isNull(aiProposals.decidedById),
      ),
    )
    .returning();
  if (!claimed) {
    const [current] = await db
      .select({ status: aiProposals.status, decidedById: aiProposals.decidedById })
      .from(aiProposals)
      .where(eq(aiProposals.id, proposalId));
    throw conflict(
      current?.decidedById
        ? "提案正在被另一位成员处理，请刷新后重试"
        : "提案已被处理，请刷新后重试",
    );
  }

  const snapshot = await captureSnapshot(proposal.projectId, operations);
  await db
    .update(aiProposals)
    .set({ beforeSnapshotJson: snapshot })
    .where(eq(aiProposals.id, proposalId));

  const createdTaskIds: string[] = [];
  const createdSkillIds: string[] = [];
  const skillFileWrites: SkillFileWriteRecord[] = [];
  try {
    await applyOperations(
      actorId,
      proposal.projectId,
      proposalId,
      operations,
      createdTaskIds,
      createdSkillIds,
      skillFileWrites,
    );
    const finalSnapshot: ProposalBeforeSnapshot = {
      ...snapshot,
      createdTaskIds,
      createdSkillIds,
      skillFileWrites,
    };
    const [updated] = await db
      .update(aiProposals)
      .set({
        status: "committed",
        beforeSnapshotJson: finalSnapshot,
      })
      .where(
        and(
          eq(aiProposals.id, proposalId),
          eq(aiProposals.status, "pending"),
          eq(aiProposals.decidedById, actorId),
        ),
      )
      .returning();
    if (!updated) throw conflict("提案状态已变化，落库中止");
    const view = (await getProposalView(proposalId))!;
    broadcastProject(proposal.projectId, { type: "proposal.decided", proposal: view });
    emitProposalWebhook("proposal.decided", view);
    return { proposal: view, committed: 1 };
  } catch (error) {
    await rollbackAppliedOperations(
      actorId,
      proposal.projectId,
      operations,
      snapshot,
      createdTaskIds,
      createdSkillIds,
      skillFileWrites,
    ).catch(() => {});
    await db
      .update(aiProposals)
      .set({ decidedById: null, decidedChannel: null, decidedAt: null })
      .where(
        and(eq(aiProposals.id, proposalId), eq(aiProposals.status, "pending")),
      );
    throw error;
  }
}
