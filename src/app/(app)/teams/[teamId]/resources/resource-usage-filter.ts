import { zonedWallClockToInstant } from "@/lib/time";

export type ResourceUsageItem = {
  id: string;
  resourceName: string;
  purpose: string | null;
  userId: string;
  userName: string;
  startTime: string; // ISO
  endTime: string | null; // ISO | null (null = 占用中)
  active: boolean;
  durationMinutes: number | null;
};

export type ResourceUsageFilter = {
  query: string;
  userIds: string[];
  /** `YYYY-MM-DDTHH:mm`（用户所在时区） */
  from: string;
  /** `YYYY-MM-DDTHH:mm`（用户所在时区） */
  to: string;
};

function parseFilterInstant(tz: string, raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return zonedWallClockToInstant(tz, trimmed).getTime();
  } catch {
    return null;
  }
}

export function isTimeRangeInverted(from: string, to: string, timeZone: string): boolean {
  const fromMs = parseFilterInstant(timeZone, from);
  const toMs = parseFilterInstant(timeZone, to);
  return fromMs !== null && toMs !== null && fromMs > toMs;
}

/**
 * 团队资源占用前端筛选（名称/用途 + 成员多选 + 精确到分钟的时间段区间重叠）。
 *
 * 时间段按「区间存在交集」判定：
 * - 占用中（endTime === null）视为持续至 +∞；
 * - 只要 [itemStart, itemEnd] 与 [fromMs, toMs] 有重叠即命中，不漏掉跨段占用。
 */
export function filterResourceUsages(
  items: ResourceUsageItem[],
  filter: ResourceUsageFilter,
  timeZone: string,
): ResourceUsageItem[] {
  const q = filter.query.trim().toLowerCase();
  const userSet = filter.userIds.length > 0 ? new Set(filter.userIds) : null;
  const fromMs = parseFilterInstant(timeZone, filter.from);
  const toMs = parseFilterInstant(timeZone, filter.to);

  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    return [];
  }

  return items.filter((item) => {
    if (q) {
      const nameHit = item.resourceName.toLowerCase().includes(q);
      const purposeHit = item.purpose ? item.purpose.toLowerCase().includes(q) : false;
      if (!nameHit && !purposeHit) return false;
    }

    if (userSet && !userSet.has(item.userId)) {
      return false;
    }

    if (fromMs !== null || toMs !== null) {
      const itemStart = new Date(item.startTime).getTime();
      const itemEnd = item.endTime ? new Date(item.endTime).getTime() : Number.POSITIVE_INFINITY;
      if (fromMs !== null && itemEnd < fromMs) return false;
      if (toMs !== null && itemStart > toMs) return false;
    }

    return true;
  });
}
