import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  milestones,
  projects,
  resourceUsages,
  taskDependencies,
  tasks,
  teamMembers,
  users,
} from "@/db/schema";
import { getProjectForUser } from "@/lib/project";
import {
  DRAFT_PARENT_TASK_ID,
  type GuardrailCheckItem,
  type GuardrailCheckKey,
  type GuardrailReport,
  type GuardrailStatus,
  type ProposalOperation,
} from "./types";

const CHECK_LABELS: Record<GuardrailCheckKey, string> = {
  entity: "实体存在性",
  dag: "依赖成环检测",
  dates: "时间窗与因果",
  version: "乐观锁防脏写",
  workload: "成员负载均衡",
  permission: "权限边界校验",
};

const WRITE_ROLES = new Set(["admin", "student"]);

function item(
  key: GuardrailCheckKey,
  status: GuardrailStatus,
  detail: string,
): GuardrailCheckItem {
  return { key, label: CHECK_LABELS[key], status, detail };
}

function score(checks: GuardrailCheckItem[]): string {
  const pass = checks.filter((c) => c.status === "pass").length;
  const warn = checks.filter((c) => c.status === "warn").length;
  const fail = checks.filter((c) => c.status === "fail").length;
  if (fail === 0 && warn === 0) return `${pass}/${checks.length} 硬约束全部通过`;
  const bits = [`${pass}/${checks.length} 通过`];
  if (warn) bits.push(`${warn} 项预警`);
  if (fail) bits.push(`${fail} 项失败`);
  return bits.join(" · ");
}

function isDate(value: string | null | undefined): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function uniqueTaskIds(operations: ProposalOperation[]): string[] {
  const hasDraftParent = operations.some((op) => op.kind === "create_task");
  const isDraftRef = (id: string) => hasDraftParent && id === DRAFT_PARENT_TASK_ID;
  const out = new Set<string>();
  for (const op of operations) {
    if (op.kind === "update_task" || op.kind === "upload_attachment") out.add(op.taskId);
    if (op.kind === "create_subtask") {
      if (!isDraftRef(op.parentTaskId)) out.add(op.parentTaskId);
    }
    if (op.kind === "edit_links") {
      if (!isDraftRef(op.predecessorId)) out.add(op.predecessorId);
      for (const id of [...op.add, ...op.remove]) {
        if (!isDraftRef(id)) out.add(id);
      }
    }
  }
  return [...out];
}

export type GuardrailInput = {
  actorId: string;
  projectId: string;
  operations: ProposalOperation[];
};

/**
 * 6 维确定性防幻觉体检。
 *
 * 只做数据库事实核验，不调用模型：实体是否存在、依赖图是否成环、日期是否越界、
 * 乐观锁基线是否漂移、成员是否过载、当前角色是否有写权限。任何一项 fail 都会让
 * 前端禁用「一键落库」；warn 允许拍板，但会高亮提示。
 */
export async function runGuardrail(input: GuardrailInput): Promise<GuardrailReport> {
  const checks: GuardrailCheckItem[] = [];
  const access = await getProjectForUser(input.actorId, input.projectId);
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, input.projectId));

  const ids = uniqueTaskIds(input.operations);
  const taskRows = ids.length
    ? await db
        .select({
          id: tasks.id,
          projectId: tasks.projectId,
          title: tasks.title,
          status: tasks.status,
          priority: tasks.priority,
          startDate: tasks.startDate,
          dueDate: tasks.dueDate,
          assigneeId: tasks.assigneeId,
          parentTaskId: tasks.parentTaskId,
          updatedAt: tasks.updatedAt,
        })
        .from(tasks)
        .where(inArray(tasks.id, ids))
    : [];
  const taskById = new Map(taskRows.map((t) => [t.id, t]));

  // 1. 实体存在性
  {
    const problems: string[] = [];
    if (!project) problems.push("项目不存在");
    if (!access) problems.push("当前用户不在项目团队");
    for (const [id, task] of taskById) {
      if (task.projectId !== input.projectId) problems.push(`任务 ${task.title} 不属于本项目`);
      if (!taskById.has(id)) problems.push(`任务 ${id} 不存在`);
    }
    for (const id of ids) if (!taskById.has(id)) problems.push(`任务 ${id} 不存在`);

    for (const op of input.operations) {
      if (op.kind === "create_task" || op.kind === "create_subtask") {
        const assigneeId = op.assigneeId;
        if (assigneeId && project) {
          const [member] = await db
            .select({ userId: teamMembers.userId })
            .from(teamMembers)
            .where(
              and(
                eq(teamMembers.teamId, project.teamId),
                eq(teamMembers.userId, assigneeId),
              ),
            );
          if (!member) problems.push(`负责人 ${op.assigneeName ?? assigneeId} 不在项目团队`);
        }
        if (op.kind === "create_task" && op.milestoneId) {
          const [m] = await db
            .select({ id: milestones.id })
            .from(milestones)
            .where(
              and(
                eq(milestones.id, op.milestoneId),
                eq(milestones.projectId, input.projectId),
              ),
            );
          if (!m) problems.push("里程碑不属于本项目");
        }
      }
      if (op.kind === "end_resource" && project) {
        const [usage] = await db
          .select({ id: resourceUsages.id, teamId: resourceUsages.teamId })
          .from(resourceUsages)
          .where(eq(resourceUsages.id, op.usageId));
        if (!usage) problems.push(`资源占用 ${op.resourceName} 不存在`);
        else if (usage.teamId !== project.teamId) problems.push("资源占用不属于本项目团队");
      }
    }
    checks.push(
      item(
        "entity",
        problems.length ? "fail" : "pass",
        problems.length ? problems.slice(0, 4).join("；") : "项目、任务、成员与资源占用均已实库核验",
      ),
    );
  }

  // 2. DAG 成环
  {
    const linkOps = input.operations.filter((op) => op.kind === "edit_links");
    if (linkOps.length === 0) {
      checks.push(item("dag", "pass", "本次变更不涉及任务依赖边，零成环风险"));
    } else {
      const edges = await db
        .select({
          predecessorId: taskDependencies.predecessorId,
          successorId: taskDependencies.successorId,
        })
        .from(taskDependencies)
        .innerJoin(tasks, eq(taskDependencies.predecessorId, tasks.id))
        .where(eq(tasks.projectId, input.projectId));
      const graph = new Map<string, Set<string>>();
      const addEdge = (from: string, to: string) => {
        if (!graph.has(from)) graph.set(from, new Set());
        graph.get(from)!.add(to);
      };
      for (const edge of edges) addEdge(edge.predecessorId, edge.successorId);

      let problem = "";
      const parentOf = (id: string): string | null | undefined => {
        if (id === DRAFT_PARENT_TASK_ID) return null; // create_task 均为顶层任务
        return taskById.get(id)?.parentTaskId;
      };
      for (const op of linkOps) {
        for (const id of op.remove) graph.get(op.predecessorId)?.delete(id);
        for (const id of op.add) {
          if (id === op.predecessorId) {
            problem = "后置任务不能是任务自身";
            break;
          }
          const predParent = parentOf(op.predecessorId);
          const succParent = parentOf(id);
          if (predParent !== undefined && succParent !== undefined && predParent !== succParent) {
            problem = "前置与后置任务须同级（同一父任务或同为顶层任务）";
            break;
          }
          addEdge(op.predecessorId, id);
        }
        if (problem) break;
      }
      if (!problem) {
        const visiting = new Set<string>();
        const visited = new Set<string>();
        const dfs = (id: string): boolean => {
          if (visiting.has(id)) return true;
          if (visited.has(id)) return false;
          visiting.add(id);
          for (const next of graph.get(id) ?? []) {
            if (dfs(next)) return true;
          }
          visiting.delete(id);
          visited.add(id);
          return false;
        };
        if ([...graph.keys()].some((id) => dfs(id))) problem = "调整后依赖图出现环";
      }
      checks.push(
        item(
          "dag",
          problem ? "fail" : "pass",
          problem || "依赖图无环，拓扑顺序可确定",
        ),
      );
    }
  }

  // 3. 时间窗与因果
  {
    const problems: string[] = [];
    for (const op of input.operations) {
      if (op.kind !== "create_task" && op.kind !== "update_task" && op.kind !== "create_subtask") {
        continue;
      }
      const existing =
        op.kind === "update_task"
          ? taskById.get(op.taskId)
          : op.kind === "create_subtask"
            ? taskById.get(op.parentTaskId)
            : undefined;
      const start =
        op.kind === "update_task"
          ? (op.patch.startDate ?? existing?.startDate ?? null)
          : op.kind === "create_task"
            ? (op.startDate ?? null)
            : null;
      const due =
        op.kind === "update_task"
          ? (op.patch.dueDate ?? existing?.dueDate ?? null)
          : (op.dueDate ?? null);
      if (start && due && isDate(start) && isDate(due) && start > due) {
        problems.push(`${op.kind === "create_task" ? op.title : existing?.title ?? "任务"}开始日晚于截止日`);
      }
      if (project && isDate(start) && project.startDate && start < project.startDate) {
        problems.push(`${existing?.title ?? "任务"}开始日早于项目开始日`);
      }
      if (project && isDate(due) && project.endDate && due > project.endDate) {
        problems.push(`${existing?.title ?? "任务"}截止日晚于项目结束日`);
      }
    }
    checks.push(
      item(
        "dates",
        problems.length ? "fail" : "pass",
        problems.length ? problems.slice(0, 3).join("；") : "起止日期与项目周期一致，无因果倒置",
      ),
    );
  }

  // 4. 乐观锁
  {
    const updateOps = input.operations.filter((op) => op.kind === "update_task");
    if (updateOps.length === 0) {
      checks.push(item("version", "pass", "新增操作无需旧版本比对"));
    } else {
      const problems: string[] = [];
      let unverified = false;
      for (const op of updateOps) {
        const task = taskById.get(op.taskId);
        if (!task) continue;
        if (!op.expectedUpdatedAt) {
          unverified = true;
          continue;
        }
        if (task.updatedAt.toISOString() !== op.expectedUpdatedAt) {
          problems.push(`任务「${task.title}」已被他人修改`);
        }
      }
      checks.push(
        item(
          "version",
          problems.length ? "fail" : unverified ? "warn" : "pass",
          problems.length
            ? problems.slice(0, 3).join("；")
            : unverified
              ? "部分更新未提供 updatedAt 基线，落库时会按最新版本执行"
              : "目标任务 updatedAt 与提案基线一致",
        ),
      );
    }
  }

  // 5. 成员负载
  {
    const assignees = new Set<string>();
    for (const op of input.operations) {
      if (op.kind === "update_task" && op.patch.assigneeId) assignees.add(op.patch.assigneeId);
      if (op.kind === "create_task" && op.assigneeId) assignees.add(op.assigneeId);
      if (op.kind === "create_subtask" && op.assigneeId) assignees.add(op.assigneeId);
    }
    if (assignees.size === 0) {
      checks.push(item("workload", "pass", "本次变更未新增负责人"));
    } else {
      const rows = await db
        .select({ assigneeId: tasks.assigneeId, status: tasks.status })
        .from(tasks)
        .where(eq(tasks.projectId, input.projectId));
      const counts = new Map<string, number>();
      for (const row of rows) {
        if (!row.assigneeId || row.status === "done") continue;
        counts.set(row.assigneeId, (counts.get(row.assigneeId) ?? 0) + 1);
      }
      const details: string[] = [];
      let status: GuardrailStatus = "pass";
      for (const id of assignees) {
        const count = (counts.get(id) ?? 0) + 1;
        if (count >= 8) status = "fail";
        else if (count >= 4 && status !== "fail") status = "warn";
        const [user] = await db.select({ name: users.name }).from(users).where(eq(users.id, id));
        details.push(`${user?.name ?? "成员"} 并行 ${count} 项`);
      }
      checks.push(
        item(
          "workload",
          status,
          status === "pass"
            ? details.join("；")
            : `${details.join("；")}，建议分流或调整截止日`,
        ),
      );
    }
  }

  // 6. 权限边界
  {
    const canWrite = Boolean(access && WRITE_ROLES.has(access.role));
    checks.push(
      item(
        "permission",
        !access ? "fail" : canWrite ? "pass" : "fail",
        !access
          ? "当前用户不是项目团队成员"
          : canWrite
            ? `角色 ${access.role} 具备项目写权限`
            : `角色 ${access.role} 只有查看权限，不能落库`,
      ),
    );
  }

  const ordered = (["entity", "dag", "dates", "version", "workload", "permission"] as const).map(
    (key) => checks.find((check) => check.key === key)!,
  );
  return {
    passed: ordered.every((check) => check.status !== "fail"),
    scoreText: score(ordered),
    checks: ordered,
  };
}
