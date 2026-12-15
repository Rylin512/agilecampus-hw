import { and, eq, gte, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import {
  aiProposals,
  approvalRequests,
  dmGroupMessages,
  libraryOperations,
  librarySourceLinks,
  libraryVersions,
  projectComments,
  taskActivities,
  taskAttachments,
  taskComments,
  tasks,
} from "@/db/schema";
import { PROJECT_SKILL_SOURCE_TYPE } from "./library/project-skill";
import { addDays, todayIn, weekdayOfDate } from "./time";

export const WELCOME_HEATMAP_WEEKS = 15;
export const WELCOME_HEATMAP_DAYS = WELCOME_HEATMAP_WEEKS * 7; // 105 天

/** 每日活跃度色阶（0 = 无活跃，1..4 递增） */
export type ActivityLevel = 0 | 1 | 2 | 3 | 4;

export type WelcomeActivityCounts = {
  /** 完成主任务（+4） */
  mainTasksDone: number;
  /** 完成子任务（+2） */
  subtasksDone: number;
  /** 推进任务状态 / 审批 / 拍板提案（+2） */
  workflowActions: number;
  /** 附件 / 资源库操作 / 项目 SKILL.md 变更（+2） */
  artifactActions: number;
  /** 评论与群聊协作原始次数（+1，沟通类每日封顶 3 分） */
  collabRaw: number;
};

export type WelcomeActivityDay = {
  /** YYYY-MM-DD（用户偏好时区） */
  date: string;
  /** 0 = 周日 .. 6 = 周六 */
  weekday: number;
  /** 当日总活跃分 */
  score: number;
  /** 5 档色阶（0 / 1–3 / 4–7 / 8–11 / 12+） */
  level: ActivityLevel;
  counts: WelcomeActivityCounts;
};

export type WelcomeActivityHeatmap = {
  /** 共 105 天，从早到晚（days[0] = today - 104d, days[104] = today） */
  days: WelcomeActivityDay[];
  /** 近 15 周总活跃分 */
  totalScore: number;
  /** 近 15 周有活跃记录的天数 */
  activeDays: number;
  /** 当前连续活跃天数（今天为 0 时若昨天活跃则从昨天起算） */
  streak: number;
  /** 窗口起始与结束日期（YYYY-MM-DD） */
  startDate: string;
  endDate: string;
};

/** 仅统计资源库中写入 / 编辑 / 版本类有效操作（排除删除、解绑等非产出操作） */
const EFFECTIVE_LIBRARY_OP_TYPES = [
  "item_created",
  "version_added",
  "version_uploaded",
  "version_restored",
  "item_edited",
  "item_saved",
  "doc_saved",
  "doc_restored",
  "doc_saved_as",
  "folder_created",
  "sync_imported",
  "project_skill_updated",
] as const;

export function scoreToActivityLevel(score: number): ActivityLevel {
  if (score <= 0) return 0;
  if (score <= 3) return 1;
  if (score <= 7) return 2;
  if (score <= 11) return 3;
  return 4;
}

export function computeDayScore(counts: WelcomeActivityCounts): number {
  const collabScore = Math.min(counts.collabRaw, 3);
  return (
    counts.mainTasksDone * 4 +
    counts.subtasksDone * 2 +
    counts.workflowActions * 2 +
    counts.artifactActions * 2 +
    collabScore
  );
}

/**
 * 聚合用户近 15 周（105 天）真实协作活跃度热力图（零 Schema 改动、并行查询、无 N+1）。
 *
 * 权重：
 * 1. 完成主任务：+4（task_activities.type='field' & field='状态' & new_value='已完成' & tasks.parent_task_id IS NULL）
 * 2. 完成子任务：+2（task_activities.type='subtask_done'）
 * 3. 推进任务状态 / 审批决定 / 拍板提案：+2
 * 4. 上传任务附件 / 资源库有效写入 / project_skill 版本变更（与 library_operations 去重）：+2
 * 5. 任务评论 / 项目评论 / 群聊消息：+1（沟通类每日封顶 3 分）
 */
export async function getWelcomeActivityHeatmap(
  userId: string,
  tz: string,
  now: Date = new Date(),
): Promise<WelcomeActivityHeatmap> {
  const endDate = todayIn(tz, now);
  const startDate = addDays(endDate, -(WELCOME_HEATMAP_DAYS - 1));
  // DB 查询边界放宽 2 天（覆盖 UTC-12..UTC+14 时区偏移），应用层按 todayIn(tz, ts) 精确裁剪
  const windowStart = new Date(now.getTime() - (WELCOME_HEATMAP_DAYS + 2) * 86_400_000);

  const [
    mainDoneRows,
    subtaskDoneRows,
    statusProgressRows,
    approvalDecidedRows,
    proposalDecidedRows,
    attachmentRows,
    libraryOpRows,
    projectSkillVersionRows,
    taskCommentRows,
    projectCommentRows,
    groupMsgRows,
  ] = await Promise.all([
    // 1) 完成主任务（+4）
    db
      .select({ ts: taskActivities.createdAt })
      .from(taskActivities)
      .innerJoin(tasks, eq(taskActivities.taskId, tasks.id))
      .where(
        and(
          eq(taskActivities.actorId, userId),
          eq(taskActivities.type, "field"),
          eq(taskActivities.field, "状态"),
          eq(taskActivities.newValue, "已完成"),
          isNull(tasks.parentTaskId),
          gte(taskActivities.createdAt, windowStart),
        ),
      ),

    // 2) 完成子任务（+2）
    db
      .select({ ts: taskActivities.createdAt })
      .from(taskActivities)
      .where(
        and(
          eq(taskActivities.actorId, userId),
          eq(taskActivities.type, "subtask_done"),
          gte(taskActivities.createdAt, windowStart),
        ),
      ),

    // 3a) 推进任务状态（+2，排除「已完成」避免与主/子任务完成重复计分）
    db
      .select({ ts: taskActivities.createdAt })
      .from(taskActivities)
      .where(
        and(
          eq(taskActivities.actorId, userId),
          eq(taskActivities.type, "field"),
          eq(taskActivities.field, "状态"),
          ne(taskActivities.newValue, "已完成"),
          gte(taskActivities.createdAt, windowStart),
        ),
      ),

    // 3b) 审批操作（+2）
    db
      .select({ ts: approvalRequests.decidedAt })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.approverId, userId),
          isNotNull(approvalRequests.decidedAt),
          gte(approvalRequests.decidedAt, windowStart),
        ),
      ),

    // 3c) 拍板幽灵提案（+2）
    db
      .select({ ts: aiProposals.decidedAt })
      .from(aiProposals)
      .where(
        and(
          eq(aiProposals.decidedById, userId),
          isNotNull(aiProposals.decidedAt),
          gte(aiProposals.decidedAt, windowStart),
        ),
      ),

    // 4a) 上传任务附件（+2）
    db
      .select({ ts: taskAttachments.createdAt })
      .from(taskAttachments)
      .where(
        and(
          eq(taskAttachments.uploaderId, userId),
          gte(taskAttachments.createdAt, windowStart),
        ),
      ),

    // 4b) 资源库写入 / 编辑 / 版本类有效操作（+2）
    db
      .select({
        itemId: libraryOperations.itemId,
        note: libraryOperations.note,
        ts: libraryOperations.createdAt,
      })
      .from(libraryOperations)
      .where(
        and(
          eq(libraryOperations.actorId, userId),
          inArray(libraryOperations.type, [...EFFECTIVE_LIBRARY_OP_TYPES]),
          gte(libraryOperations.createdAt, windowStart),
        ),
      ),

    // 4c) 项目 SKILL.md 版本变更（通过 library_source_links.source_type='project_skill' 精确关联）
    db
      .select({
        itemId: libraryVersions.itemId,
        version: libraryVersions.version,
        ts: libraryVersions.createdAt,
      })
      .from(libraryVersions)
      .innerJoin(
        librarySourceLinks,
        and(
          eq(librarySourceLinks.itemId, libraryVersions.itemId),
          eq(librarySourceLinks.sourceType, PROJECT_SKILL_SOURCE_TYPE),
        ),
      )
      .where(
        and(
          eq(libraryVersions.createdById, userId),
          gte(libraryVersions.createdAt, windowStart),
        ),
      ),

    // 5a) 任务评论（+1，沟通类合并封顶 3）
    db
      .select({ ts: taskComments.createdAt })
      .from(taskComments)
      .where(
        and(
          eq(taskComments.authorId, userId),
          gte(taskComments.createdAt, windowStart),
        ),
      ),

    // 5b) 项目评论（+1，沟通类合并封顶 3）
    db
      .select({ ts: projectComments.createdAt })
      .from(projectComments)
      .where(
        and(
          eq(projectComments.authorId, userId),
          gte(projectComments.createdAt, windowStart),
        ),
      ),

    // 5c) 群聊消息（+1，沟通类合并封顶 3）
    db
      .select({ ts: dmGroupMessages.createdAt })
      .from(dmGroupMessages)
      .where(
        and(
          eq(dmGroupMessages.senderId, userId),
          gte(dmGroupMessages.createdAt, windowStart),
        ),
      ),
  ]);

  // 构造 105 天连续桶
  const bucketMap = new Map<string, WelcomeActivityCounts>();
  const dateList: string[] = [];
  for (let i = 0; i < WELCOME_HEATMAP_DAYS; i++) {
    const day = addDays(startDate, i);
    dateList.push(day);
    bucketMap.set(day, {
      mainTasksDone: 0,
      subtasksDone: 0,
      workflowActions: 0,
      artifactActions: 0,
      collabRaw: 0,
    });
  }

  const bump = (ts: Date | null | undefined, field: keyof WelcomeActivityCounts) => {
    if (!ts) return;
    const day = todayIn(tz, ts);
    const bucket = bucketMap.get(day);
    if (bucket) bucket[field] += 1;
  };

  for (const r of mainDoneRows) bump(r.ts, "mainTasksDone");
  for (const r of subtaskDoneRows) bump(r.ts, "subtasksDone");
  for (const r of statusProgressRows) bump(r.ts, "workflowActions");
  for (const r of approvalDecidedRows) bump(r.ts, "workflowActions");
  for (const r of proposalDecidedRows) bump(r.ts, "workflowActions");
  for (const r of attachmentRows) bump(r.ts, "artifactActions");

  // 记录 library_operations 已覆盖的 (itemId, day, versionTag) 集合，防止与 project_skill 版本重复计分
  const opVersionKeys = new Set<string>();
  const opItemDayKeys = new Set<string>();
  for (const r of libraryOpRows) {
    bump(r.ts, "artifactActions");
    if (r.itemId && r.ts) {
      const day = todayIn(tz, r.ts);
      opItemDayKeys.add(`${r.itemId}:${day}`);
      if (r.note) opVersionKeys.add(`${r.itemId}:${r.note}`);
    }
  }

  const seenSkillVersions = new Set<string>();
  for (const r of projectSkillVersionRows) {
    if (!r.ts) continue;
    const verTag = `v${r.version}`;
    const verUnique = `${r.itemId}:${verTag}`;
    if (seenSkillVersions.has(verUnique)) continue;
    seenSkillVersions.add(verUnique);

    const day = todayIn(tz, r.ts);
    // 若 library_operations 已记录过该条目的对应版本或当日有效操作，则不再重复计分
    if (opVersionKeys.has(verUnique) || opItemDayKeys.has(`${r.itemId}:${day}`)) {
      continue;
    }
    bump(r.ts, "artifactActions");
  }

  for (const r of taskCommentRows) bump(r.ts, "collabRaw");
  for (const r of projectCommentRows) bump(r.ts, "collabRaw");
  for (const r of groupMsgRows) bump(r.ts, "collabRaw");

  let totalScore = 0;
  let activeDays = 0;
  const days: WelcomeActivityDay[] = dateList.map((date) => {
    const counts = bucketMap.get(date)!;
    const score = computeDayScore(counts);
    const level = scoreToActivityLevel(score);
    totalScore += score;
    if (score > 0) activeDays += 1;
    return {
      date,
      weekday: weekdayOfDate(date),
      score,
      level,
      counts,
    };
  });

  // 连续活跃天数（Streak）：今天未活跃但昨天活跃时，从昨天起算当前保持中的连击
  let streak = 0;
  let cursor = days.length - 1;
  if (cursor >= 0 && days[cursor].score === 0 && cursor - 1 >= 0 && days[cursor - 1].score > 0) {
    cursor -= 1;
  }
  while (cursor >= 0 && days[cursor].score > 0) {
    streak += 1;
    cursor -= 1;
  }

  return {
    days,
    totalScore,
    activeDays,
    streak,
    startDate,
    endDate,
  };
}
