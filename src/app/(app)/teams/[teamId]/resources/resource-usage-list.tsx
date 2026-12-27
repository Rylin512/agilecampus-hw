"use client";

import { useMemo, useState } from "react";
import { formatShortDateTime } from "@/lib/time";
import { endResourceAction } from "./actions";
import {
  filterResourceUsages,
  isTimeRangeInverted,
  type ResourceUsageItem,
} from "./resource-usage-filter";

function fmtDuration(min: number): string {
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`;
}

export function ResourceUsageList({
  teamId,
  timeZone,
  currentUserId,
  isAdmin,
  usages,
}: {
  teamId: string;
  timeZone: string;
  currentUserId: string;
  isAdmin: boolean;
  usages: ResourceUsageItem[];
}) {
  const [query, setQuery] = useState("");
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  // 从当前记录中提取成员列表（按记录条数降序）
  const members = useMemo(() => {
    const map = new Map<string, { userId: string; userName: string; count: number }>();
    for (const u of usages) {
      const prev = map.get(u.userId);
      if (prev) prev.count += 1;
      else map.set(u.userId, { userId: u.userId, userName: u.userName, count: 1 });
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }, [usages]);

  const hasActiveFilter =
    query.trim().length > 0 || selectedUserIds.length > 0 || from.length > 0 || to.length > 0;
  const rangeInverted = isTimeRangeInverted(from, to, timeZone);

  const filtered = useMemo(
    () =>
      filterResourceUsages(
        usages,
        { query, userIds: selectedUserIds, from, to },
        timeZone,
      ),
    [usages, query, selectedUserIds, from, to, timeZone],
  );

  const active = useMemo(() => filtered.filter((u) => u.active), [filtered]);
  const ended = useMemo(() => filtered.filter((u) => !u.active), [filtered]);

  function toggleMember(userId: string) {
    setSelectedUserIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );
  }

  function resetFilters() {
    setQuery("");
    setSelectedUserIds([]);
    setFrom("");
    setTo("");
  }

  const canEnd = (userId: string) => userId === currentUserId || isAdmin;

  const renderUsageCard = (u: ResourceUsageItem) => (
    <li key={u.id} className="ac-card flex items-center justify-between gap-4 p-4">
      <div className="flex min-w-0 items-start gap-3">
        <span
          aria-hidden
          className={`ru-dot mt-2 ${u.active ? "ru-dot-active" : "ru-dot-ended"}`}
        />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">{u.resourceName}</span>
            {u.active ? (
              <span className="ac-badge ru-badge-active">占用中</span>
            ) : (
              <span className="ac-badge bg-low-soft text-low">
                {fmtDuration(u.durationMinutes!)}
              </span>
            )}
            {u.purpose && <span className="text-xs text-ink-faint">· {u.purpose}</span>}
          </div>
          <p className="mt-0.5 text-xs text-ink-soft">
            {u.userName} · {formatShortDateTime(timeZone, new Date(u.startTime))}
            {u.endTime ? ` → ${formatShortDateTime(timeZone, new Date(u.endTime))}` : " 起"}
          </p>
        </div>
      </div>
      {u.active && canEnd(u.userId) && (
        <form action={endResourceAction}>
          <input type="hidden" name="teamId" value={teamId} />
          <input type="hidden" name="usageId" value={u.id} />
          <button className="ac-btn-ghost whitespace-nowrap">结束占用</button>
        </form>
      )}
    </li>
  );

  return (
    <section className="space-y-4" data-tutorial="resource-list">
      <h2 className="font-display text-lg font-semibold text-ink">占用记录</h2>

      {usages.length === 0 ? (
        <div className="ac-card p-8 text-center text-sm text-ink-soft">
          暂无占用记录——用上方表单登记第一条。
        </div>
      ) : (
        <>
          {/* 常驻透明筛选条（沿用「所有项目」同款 bg-sunken + ac-field + ac-badge 胶囊风格） */}
          <div className="space-y-2.5 rounded-xl border border-line bg-sunken p-3 text-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索资源名称或用途"
                aria-label="搜索资源名称或用途"
                className="ac-field w-full sm:w-52"
              />
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-ink-soft">时间段</span>
                <input
                  type="datetime-local"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                  aria-label="筛选开始时间"
                  title="筛选时间段开始"
                  className="ac-field w-full sm:w-44"
                />
                <span className="text-xs text-ink-faint" aria-hidden>
                  至
                </span>
                <input
                  type="datetime-local"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  aria-label="筛选结束时间"
                  title="筛选时间段结束"
                  className="ac-field w-full sm:w-44"
                />
              </span>
            </div>

            {rangeInverted && (
              <p className="text-xs text-high">开始时间晚于结束时间，请调整筛选区间。</p>
            )}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {members.length > 0 && (
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium text-ink-soft">成员</span>
                  <button
                    type="button"
                    onClick={() => setSelectedUserIds([])}
                    aria-pressed={selectedUserIds.length === 0}
                    className={`ac-badge transition ${
                      selectedUserIds.length === 0
                        ? "ru-chip-active bg-primary text-white"
                        : "bg-surface text-ink-soft hover:bg-primary-soft hover:text-primary"
                    }`}
                  >
                    全部
                  </button>
                  {members.map((m) => {
                    const selected = selectedUserIds.includes(m.userId);
                    return (
                      <button
                        key={m.userId}
                        type="button"
                        onClick={() => toggleMember(m.userId)}
                        aria-pressed={selected}
                        className={`ac-badge transition ${
                          selected
                            ? "ru-chip-active bg-primary text-white"
                            : "bg-surface text-ink-soft hover:bg-primary-soft hover:text-primary"
                        }`}
                      >
                        {m.userName}
                      </button>
                    );
                  })}
                </span>
              )}
              <span className="text-xs text-ink-faint">
                {hasActiveFilter
                  ? `显示 ${filtered.length} / ${usages.length} 条`
                  : `共 ${usages.length} 条`}
              </span>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="text-xs text-ink-faint hover:text-high"
                >
                  清除筛选
                </button>
              )}
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="ac-card p-8 text-center text-sm text-ink-soft">
              没有符合条件的占用记录。
            </div>
          ) : (
            <div className="space-y-5">
              {active.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="flex items-center gap-2 px-1 text-xs font-semibold tracking-wide text-ink-soft">
                    <span aria-hidden className="ru-dot ru-dot-active" />
                    <span>占用中</span>
                    <span className="font-normal tabular-nums text-ink-faint">
                      ({active.length})
                    </span>
                  </h3>
                  <ul className="space-y-2">{active.map(renderUsageCard)}</ul>
                </div>
              )}
              {ended.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="flex items-center gap-2 px-1 text-xs font-semibold tracking-wide text-ink-soft">
                    <span aria-hidden className="ru-dot ru-dot-ended" />
                    <span>已结束</span>
                    <span className="font-normal tabular-nums text-ink-faint">
                      ({ended.length})
                    </span>
                  </h3>
                  <ul className="space-y-2">{ended.map(renderUsageCard)}</ul>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
