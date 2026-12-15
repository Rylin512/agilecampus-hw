import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { aiProposals } from "@/db/schema";
import { listPendingApprovalsForApprover } from "./approval";
import { listMyProjects } from "./project";
import { listMyTasks } from "./task";
import { listMyTaskPlans, type TaskPlanSegment } from "./task-plan";
import { addDays, todayIn, weekdayOfDate } from "./time";
import { buildWorkbenchStats } from "./workbench-stats";
import {
  getWelcomeActivityHeatmap,
  type WelcomeActivityHeatmap,
} from "./welcome-activity";

export type WelcomeStats = {
  overdue: number;
  dueToday: number;
  dueThisWeek: number;
  doing: number;
  plannedToday: number;
};

export type WelcomeFocusTask = {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  status: "todo" | "doing" | "done";
  priority: "low" | "medium" | "high";
  dueDate: string | null;
  /** overdue | today | soon | normal */
  urgency: "overdue" | "today" | "soon" | "normal";
  href: string;
};

export type WelcomeActiveProject = {
  id: string;
  name: string;
  teamName: string;
  taskTotal: number;
  doneCount: number;
  percent: number;
  href: string;
};

export type WelcomePageData = {
  stats: WelcomeStats;
  heatmap: WelcomeActivityHeatmap;
  focusTasks: WelcomeFocusTask[];
  activeProjects: WelcomeActiveProject[];
  pendingProposalsCount: number;
  pendingApprovalsCount: number;
};

/**
 * 今日计划数：计划段是闭区间，一个任务当天可能有多段；按「任务」去重，
 * 与日程表格子里的 `plannedTasksOnDay` 口径一致。
 */
export function countPlannedTasksOnDay(
  plans: Record<string, TaskPlanSegment[]>,
  day: string,
): number {
  return Object.values(plans).filter((segments) =>
    segments.some((segment) => segment.start <= day && day <= segment.end),
  ).length;
}

const PRIORITY_WEIGHT: Record<"high" | "medium" | "low", number> = {
  high: 0,
  medium: 1,
  low: 2,
};

/**
 * 从我的任务中挑出「今日聚焦 Top 3」：
 * 过滤掉已完成任务，按 逾期 → 今日截止 → 近期截止（越近越前）→ 优先级 → 进行中 排序。
 */
function pickFocusTasks(
  myTasks: Awaited<ReturnType<typeof listMyTasks>>,
  today: string,
  soonEnd: string,
  limit = 3,
): WelcomeFocusTask[] {
  const open = myTasks.filter((t) => t.status !== "done");

  const bucketRank = (due: string | null): number => {
    if (!due) return 3;
    if (due < today) return 0; // 已逾期
    if (due === today) return 1; // 今日截止
    if (due <= soonEnd) return 2; // 近期截止
    return 3;
  };

  const sorted = [...open].sort((a, b) => {
    const rankDiff = bucketRank(a.dueDate) - bucketRank(b.dueDate);
    if (rankDiff !== 0) return rankDiff;

    // 同档内有截止日则按截止日升序（越早越紧迫）
    if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) {
      return a.dueDate.localeCompare(b.dueDate);
    }
    if (a.dueDate && !b.dueDate) return -1;
    if (!a.dueDate && b.dueDate) return 1;

    // 优先级 high > medium > low
    const prioDiff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
    if (prioDiff !== 0) return prioDiff;

    // 进行中优先于待办
    if (a.status !== b.status) return a.status === "doing" ? -1 : 1;

    return a.id.localeCompare(b.id);
  });

  return sorted.slice(0, limit).map((t) => {
    const urgency: WelcomeFocusTask["urgency"] =
      t.dueDate && t.dueDate < today
        ? "overdue"
        : t.dueDate === today
          ? "today"
          : t.dueDate && t.dueDate <= soonEnd
            ? "soon"
            : "normal";
    return {
      id: t.id,
      title: t.title,
      projectId: t.projectId,
      projectName: t.projectName,
      status: t.status,
      priority: t.priority,
      dueDate: t.dueDate,
      urgency,
      href: `/projects/${t.projectId}/tasks/${t.id}`,
    };
  });
}

/**
 * 欢迎页基础统计（保留旧导出以兼容现有调用方/单测）。
 */
export async function getWelcomeStats(userId: string, tz: string): Promise<WelcomeStats> {
  const tasks = await listMyTasks(userId);
  const today = todayIn(tz);
  const weekEnd = addDays(today, (7 - weekdayOfDate(today)) % 7);
  const stats = buildWorkbenchStats(tasks, today, weekEnd);

  const plans = await listMyTaskPlans(
    userId,
    tasks.map((task) => task.id),
  );

  return {
    overdue: stats.overdue,
    dueToday: stats.today,
    dueThisWeek: stats.week,
    doing: stats.doing,
    plannedToday: countPlannedTasksOnDay(plans, today),
  };
}

/**
 * 欢迎页全量数据（只读）：中轴统计 + 左侧 15 周热力图 + 右侧「此刻聚焦 / 进行中项目 / 待办角标」。
 * 所有独立域查询均走 Promise.all 并行执行，复用现有 listMyTasks / listMyProjects / listPendingApprovalsForApprover。
 */
export async function getWelcomePageData(
  userId: string,
  tz: string,
): Promise<WelcomePageData> {
  const now = new Date();
  const today = todayIn(tz, now);
  const weekEnd = addDays(today, (7 - weekdayOfDate(today)) % 7);
  const soonEnd = addDays(today, 3);

  const [myTasks, myProjects, pendingApprovals, heatmap] = await Promise.all([
    listMyTasks(userId),
    listMyProjects(userId),
    listPendingApprovalsForApprover(userId),
    getWelcomeActivityHeatmap(userId, tz, now),
  ]);

  const activeProjectRows = myProjects.filter((p) => p.status === "active");
  const activeProjectIds = activeProjectRows.map((p) => p.id);

  const [plans, pendingProposalsCount] = await Promise.all([
    listMyTaskPlans(
      userId,
      myTasks.map((t) => t.id),
    ),
    activeProjectIds.length > 0
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(aiProposals)
          .where(
            and(
              inArray(aiProposals.projectId, activeProjectIds),
              eq(aiProposals.status, "pending"),
            ),
          )
          .then((rows) => rows[0]?.count ?? 0)
      : Promise.resolve(0),
  ]);

  const workbenchStats = buildWorkbenchStats(myTasks, today, weekEnd);
  const stats: WelcomeStats = {
    overdue: workbenchStats.overdue,
    dueToday: workbenchStats.today,
    dueThisWeek: workbenchStats.week,
    doing: workbenchStats.doing,
    plannedToday: countPlannedTasksOnDay(plans, today),
  };

  const focusTasks = pickFocusTasks(myTasks, today, soonEnd, 3);

  const activeProjects: WelcomeActiveProject[] = activeProjectRows.slice(0, 4).map((p) => ({
    id: p.id,
    name: p.name,
    teamName: p.teamName,
    taskTotal: p.taskTotal,
    doneCount: p.doneCount,
    percent: p.taskTotal > 0 ? Math.round((p.doneCount / p.taskTotal) * 100) : 0,
    href: `/projects/${p.id}`,
  }));

  return {
    stats,
    heatmap,
    focusTasks,
    activeProjects,
    pendingProposalsCount,
    pendingApprovalsCount: pendingApprovals.length,
  };
}
