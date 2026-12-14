// 看板列的卡片排序：已置顶卡片最前（按 pinnedAt 倒序），其余保持原有规则。纯函数，便于单测。

export type BoardTaskLike = {
  status: string;
  dueDate: string | null;
  personalPinnedAt?: Date | string | null;
  pinnedAt?: Date | string | null;
};

function toPinMillis(v: Date | string | null | undefined): number | null {
  if (!v) return null;
  const ms = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * 项目页看板排序：已置顶的卡片排最上方（按 pinnedAt 倒序），未置顶保持原有相对顺序（稳定排序）。
 */
export function sortPinnedTasks<T extends { pinnedAt?: Date | string | null }>(
  tasks: readonly T[],
): T[] {
  return tasks
    .map((task, index) => ({ task, index, pinMs: toPinMillis(task.pinnedAt) }))
    .sort((a, b) => {
      const aPinned = a.pinMs !== null;
      const bPinned = b.pinMs !== null;
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      if (aPinned && bPinned && a.pinMs !== b.pinMs) {
        return (b.pinMs as number) - (a.pinMs as number);
      }
      return a.index - b.index;
    })
    .map((entry) => entry.task);
}

/**
 * 逾期 = 未完成且截止日早于用户时区的今天。
 * 已完成任务即使截止日已过也不算逾期 —— 它不再需要提醒。
 */
export function isOverdueTask(task: BoardTaskLike, today: string): boolean {
  return task.status !== "done" && task.dueDate !== null && task.dueDate < today;
}

/**
 * 工作台看板列排序：
 * 1. 已置顶卡片始终最前（按各自作用域的 pinnedAt 倒序）；
 * 2. 未置顶卡片中，逾期卡片靠前（按截止日从早到晚），其余保持原有相对顺序（稳定排序）。
 */
export function sortBoardTasks<T extends BoardTaskLike>(tasks: readonly T[], today: string): T[] {
  return tasks
    .map((task, index) => ({
      task,
      index,
      pinMs: toPinMillis(task.personalPinnedAt ?? task.pinnedAt),
    }))
    .sort((a, b) => {
      const aPinned = a.pinMs !== null;
      const bPinned = b.pinMs !== null;
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      if (aPinned && bPinned) {
        if (a.pinMs !== b.pinMs) return (b.pinMs as number) - (a.pinMs as number);
        return a.index - b.index;
      }
      const aOverdue = isOverdueTask(a.task, today);
      const bOverdue = isOverdueTask(b.task, today);
      if (aOverdue !== bOverdue) return aOverdue ? -1 : 1;
      if (!aOverdue) return a.index - b.index;
      const aDue = a.task.dueDate ?? "";
      const bDue = b.task.dueDate ?? "";
      if (aDue !== bDue) return aDue < bDue ? -1 : 1;
      return a.index - b.index;
    })
    .map((entry) => entry.task);
}
