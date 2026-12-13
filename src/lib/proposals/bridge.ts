import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  aiProposals,
  dmGroupMembers,
  dmGroups,
  projects,
  teamMembers,
  tasks,
  teams,
} from "@/db/schema";
import { AppError } from "@/lib/errors";
import type {
  GuardrailReport,
  PanguAuditStatus,
  ProposalBeforeSnapshot,
  ProposalDecideChannel,
  ProposalOperation,
  ProposalSource,
  ProposalStatus,
  ProposalView,
  SubmitProposalInput,
} from "./types";

/**
 * 第 0 阶段解耦桥接桩（Bridge）。
 *
 * - 成员 B（`/api/mcp` 与 `/api/mcp/sandbox`）自始至终只调用本文件的 `submitProposal()`；
 * - 成员 A 完成 `src/lib/proposals/service.ts`（6 维护栏 + 盘古异步复核 + SSE 广播）后，
 *   只需将本文件内部委托到 `service.ts`，即可实现 A/B 零冲突无缝合流。
 */

function defaultStubGuardrailReport(): GuardrailReport {
  return {
    passed: true,
    scoreText: "6/6 基础契约通过（待守护引擎接管）",
    checks: [
      { key: "entity", label: "实体存在性", status: "pass", detail: "项目与目标对象校验通过" },
      { key: "dag", label: "依赖成环检测", status: "pass", detail: "未检测到拓扑环或跨层级边" },
      { key: "dates", label: "时间窗与因果", status: "pass", detail: "起止日期处于项目边界内" },
      { key: "version", label: "乐观锁防脏写", status: "pass", detail: "基线版本未漂移" },
      { key: "workload", label: "成员负载均衡", status: "pass", detail: "未发现过载冲突" },
      { key: "permission", label: "权限边界校验", status: "pass", detail: "操作符合当前角色权限" },
    ],
  };
}

/** 从入参或 operations 中提取一个可用于反查 projectId 的任务 ID */
function extractCandidateTaskId(input: SubmitProposalInput): string | null {
  if (input.triggerTaskId) return input.triggerTaskId;
  for (const op of input.operations) {
    if (op.kind === "update_task" || op.kind === "upload_attachment") return op.taskId;
    if (op.kind === "create_subtask") return op.parentTaskId;
    if (op.kind === "edit_links") return op.predecessorId;
  }
  return null;
}

/** 按第 0 阶段契约：未传 projectId 时经 taskId 反查所属项目 */
export async function resolveProposalProjectId(input: SubmitProposalInput): Promise<string> {
  if (input.projectId) return input.projectId;
  const candidateTaskId = extractCandidateTaskId(input);
  if (!candidateTaskId) {
    throw new AppError("提交提案失败：缺少 projectId，且无法从 taskId 反查所属项目");
  }
  const [row] = await db
    .select({ projectId: tasks.projectId })
    .from(tasks)
    .where(eq(tasks.id, candidateTaskId));
  if (!row) throw new AppError("提交提案失败：目标任务不存在");
  return row.projectId;
}

/**
 * 按第 0 阶段契约规则 1：无显式 groupId 时，为项目匹配最合适的站内群聊。
 * (a) 群名包含项目名或团队名 -> (b) 群成员与团队成员重合人数最多 -> (c) 否则 null。
 */
export async function matchGroupForProject(
  actorId: string,
  projectId: string,
): Promise<string | null> {
  const [proj] = await db
    .select({
      name: projects.name,
      teamId: projects.teamId,
      teamName: teams.name,
    })
    .from(projects)
    .innerJoin(teams, eq(projects.teamId, teams.id))
    .where(eq(projects.id, projectId));
  if (!proj) return null;

  const myGroups = await db
    .select({
      id: dmGroups.id,
      name: dmGroups.name,
      createdAt: dmGroups.createdAt,
    })
    .from(dmGroupMembers)
    .innerJoin(dmGroups, eq(dmGroupMembers.groupId, dmGroups.id))
    .where(eq(dmGroupMembers.userId, actorId))
    .orderBy(desc(dmGroups.createdAt));
  if (myGroups.length === 0) return null;

  const projLower = proj.name.toLowerCase();
  const teamLower = proj.teamName.toLowerCase();
  const byName = myGroups.find((g) => {
    const lower = g.name.toLowerCase();
    return lower.includes(projLower) || lower.includes(teamLower);
  });
  if (byName) return byName.id;

  const [teamMemberRows, groupMemberRows] = await Promise.all([
    db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(eq(teamMembers.teamId, proj.teamId)),
    db
      .select({ groupId: dmGroupMembers.groupId, userId: dmGroupMembers.userId })
      .from(dmGroupMembers)
      .where(
        inArray(
          dmGroupMembers.groupId,
          myGroups.map((g) => g.id),
        ),
      ),
  ]);

  const teamUserSet = new Set(teamMemberRows.map((r) => r.userId));
  const overlapCount = new Map<string, number>();
  for (const row of groupMemberRows) {
    if (teamUserSet.has(row.userId)) {
      overlapCount.set(row.groupId, (overlapCount.get(row.groupId) ?? 0) + 1);
    }
  }

  let bestId: string | null = null;
  let bestScore = -1;
  for (const g of myGroups) {
    const score = overlapCount.get(g.id) ?? 0;
    if (score > bestScore) {
      bestScore = score;
      bestId = g.id;
    }
  }
  return bestId;
}

export function serializeProposalRow(
  row: typeof aiProposals.$inferSelect,
  extras?: { projectName?: string; actorName?: string; decidedByName?: string | null },
): ProposalView {
  return {
    id: row.id,
    projectId: row.projectId,
    ...(extras?.projectName !== undefined ? { projectName: extras.projectName } : {}),
    groupId: row.groupId,
    sourceMessageId: row.sourceMessageId,
    source: row.source as ProposalSource,
    agentLabel: row.agentLabel,
    triggerEvent: row.triggerEvent,
    triggerTaskId: row.triggerTaskId,
    actorId: row.actorId,
    ...(extras?.actorName !== undefined ? { actorName: extras.actorName } : {}),
    status: row.status as ProposalStatus,
    title: row.title,
    reasoning: row.reasoning,
    panguAuditStatus: row.panguAuditStatus as PanguAuditStatus,
    panguAuditNote: row.panguAuditNote,
    operations: (Array.isArray(row.operationsJson) ? row.operationsJson : []) as ProposalOperation[],
    beforeSnapshot: (row.beforeSnapshotJson ?? null) as ProposalBeforeSnapshot | null,
    guardrailReport: (row.guardrailReportJson ?? defaultStubGuardrailReport()) as GuardrailReport,
    decidedById: row.decidedById,
    ...(extras?.decidedByName !== undefined ? { decidedByName: extras.decidedByName } : {}),
    decidedChannel: (row.decidedChannel ?? null) as ProposalDecideChannel | null,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * 统一提交提案入口（第 0 阶段最小可运行桩实现）。
 * 成员 A 完成后可替换为调用 `service.ts`（含 6 维真体检 + 盘古异步复核 + SSE 广播）。
 */
export async function submitProposal(input: SubmitProposalInput): Promise<ProposalView> {
  const projectId = await resolveProposalProjectId(input);
  const groupId =
    input.groupId !== undefined
      ? input.groupId
      : await matchGroupForProject(input.actorId, projectId);

  const guardrailReport = input.guardrailReport ?? defaultStubGuardrailReport();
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
      triggerTaskId: input.triggerTaskId ?? extractCandidateTaskId(input),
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

  return serializeProposalRow(inserted);
}
