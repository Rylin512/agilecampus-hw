"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { BrandLogo } from "@/components/brand-logo";
import { clockParts } from "@/lib/time";
import type { WelcomeActiveProject, WelcomeFocusTask } from "@/lib/welcome";
import type { WelcomeActivityDay, WelcomeActivityHeatmap } from "@/lib/welcome-activity";

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];

// 名言池 · 古今中外 · 贴合「学习 / 安静 / 思考」
const QUOTES = [
  { t: "学而不思则罔，思而不学则殆", a: "孔子" },
  { t: "博学之，审问之，慎思之，明辨之，笃行之", a: "《中庸》" },
  { t: "业精于勤，荒于嬉；行成于思，毁于随", a: "韩愈" },
  { t: "读书破万卷，下笔如有神", a: "杜甫" },
  { t: "问渠那得清如许？为有源头活水来", a: "朱熹" },
  { t: "静故了群动，空故纳万境", a: "苏轼" },
  { t: "非宁静无以致远", a: "诸葛亮" },
  { t: "独立之精神，自由之思想", a: "陈寅恪" },
  { t: "怕什么真理无穷，进一寸有一寸的欢喜", a: "胡适" },
  { t: "哪里有天才，我是把别人喝咖啡的工夫都用在工作上了", a: "鲁迅" },
  { t: "我思故我在", a: "笛卡尔" },
  { t: "人是一根会思考的芦苇", a: "帕斯卡" },
  { t: "我唯一知道的，就是我一无所知", a: "苏格拉底" },
  { t: "如果我看得更远，是因为我站在巨人的肩膀上", a: "牛顿" },
];

type Props = {
  username: string;
  /** 用户所选时区：钟面、日期、昼夜与问候语一律按它算，不按浏览器本地时间 */
  timeZone: string;
  overdue: number;
  dueToday: number;
  dueThisWeek: number;
  doing: number;
  /** 今日计划：日程表里覆盖今天的排期任务数 */
  plannedToday: number;
  /** 左翼：近 15 周（105 天）协作活跃度热力图 */
  heatmap: WelcomeActivityHeatmap;
  /** 右翼：今日聚焦 Top 3 任务 */
  focusTasks: WelcomeFocusTask[];
  /** 右翼：进行中项目进度（前 3–4 个） */
  activeProjects: WelcomeActiveProject[];
  /** 右翼：待拍板幽灵提案总数 */
  pendingProposalsCount: number;
  /** 右翼：待我审批总数 */
  pendingApprovalsCount: number;
};

function formatShortDate(ymd: string): string {
  const [, m, d] = ymd.split("-");
  return `${Number(m)}月${Number(d)}日`;
}

function formatMonthRange(startDate: string, endDate: string): string {
  const [sy, sm] = startDate.split("-");
  const [ey, em] = endDate.split("-");
  if (sy === ey && sm === em) return `${Number(em)}月`;
  return `${Number(sm)}月 – ${Number(em)}月`;
}

function summarizeDayCounts(day: WelcomeActivityDay): string {
  if (day.score === 0) return "当日暂无记录";
  const parts: string[] = [];
  if (day.counts.mainTasksDone > 0) parts.push(`主任务 ${day.counts.mainTasksDone}`);
  if (day.counts.subtasksDone > 0) parts.push(`子任务 ${day.counts.subtasksDone}`);
  if (day.counts.workflowActions > 0) parts.push(`推进/审批 ${day.counts.workflowActions}`);
  if (day.counts.artifactActions > 0) parts.push(`文件/技能 ${day.counts.artifactActions}`);
  if (day.counts.collabRaw > 0) parts.push(`协作 ${day.counts.collabRaw}`);
  return parts.join(" · ");
}

function formatDueBadge(task: WelcomeFocusTask): string {
  if (task.urgency === "overdue") {
    return task.dueDate ? `逾期 ${formatShortDate(task.dueDate)}` : "已逾期";
  }
  if (task.urgency === "today") return "今日截止";
  if (task.dueDate) return `${formatShortDate(task.dueDate)} 截止`;
  return task.status === "doing" ? "进行中" : "待办";
}

export function WelcomeScreen({
  username,
  timeZone,
  overdue,
  dueToday,
  dueThisWeek,
  doing,
  plannedToday,
  heatmap,
  focusTasks,
  activeProjects,
  pendingProposalsCount,
  pendingApprovalsCount,
}: Props) {
  const [now, setNow] = useState<Date | null>(null);
  const [quote] = useState(() => QUOTES[Math.floor(Math.random() * QUOTES.length)]);
  const [day, setDay] = useState(false);
  const [hoveredDay, setHoveredDay] = useState<WelcomeActivityDay | null>(null);
  const [rightTab, setRightTab] = useState<"focus" | "projects">("focus");

  useEffect(() => {
    const tick = () => {
      const d = new Date();
      setNow(d);
      const force = /[?&]day/.test(window.location.search)
        ? true
        : /[?&]night/.test(window.location.search)
          ? false
          : null;
      const h = clockParts(timeZone, d).hour;
      setDay(force !== null ? force : h >= 5 && h < 18);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [timeZone]);

  // 将 105 天拆为 15 列 × 7 行（从左到右为第 1..15 周，最右下角为今天）
  const heatmapWeeks = useMemo(() => {
    const weeks: WelcomeActivityDay[][] = [];
    for (let i = 0; i < heatmap.days.length; i += 7) {
      weeks.push(heatmap.days.slice(i, i + 7));
    }
    return weeks;
  }, [heatmap.days]);

  const clock = now ? clockParts(timeZone, now) : null;
  const h = clock?.hour;
  const hh = clock?.hh ?? "--";
  const mm = clock?.mm ?? "--";
  const ss = clock?.ss ?? "--";
  const dateStr = clock ? `${clock.dateLabel} · 星期${WEEK[clock.weekday]}` : "— —";

  let greet = "…";
  if (h !== undefined) {
    if (h < 5) greet = "夜深了";
    else if (h < 9) greet = "早上好";
    else if (h < 12) greet = "上午好";
    else if (h < 14) greet = "中午好";
    else if (h < 18) greet = "下午好";
    else greet = "晚上好";
  }

  const cls = `welcome${day ? " day" : ""} reveal`;
  const proposalHref = activeProjects[0]?.href ?? "/dashboard";
  const showPendingBadges = pendingProposalsCount > 0 || pendingApprovalsCount > 0;

  return (
    <div className={cls}>
      <div className="bg" />
      <div className="blob b1" />
      <div className="blob b2" />
      <div className="blob b3" />

      <div className="brand">
        <BrandLogo size="sm" showWordmark={false} />
        <div className="name">
          <b>AgileCampus</b> · 敏捷校园
        </div>
      </div>

      <div className="welcome-stage">
        {/* 左翼：近 15 周协作活跃度热力图 */}
        <aside className="wing wing-left" aria-label="近 15 周协作活跃度">
          <div className="wing-head">
            <div className="wing-title">
              <svg
                viewBox="0 0 24 24"
                className="wing-icon"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <rect x="3" y="4" width="18" height="17" rx="2" />
                <path d="M8 2v4M16 2v4M3 10h18" />
                <path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01" />
              </svg>
              <span>
                近 15 周活跃 · <b>{heatmap.activeDays}</b> 天
              </span>
            </div>
            <span className="wing-streak" title="当前连续活跃天数">
              <svg
                viewBox="0 0 24 24"
                className="wing-streak-icon"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />
              </svg>
              {heatmap.streak}天
            </span>
          </div>

          <div
            className="hm-grid"
            role="grid"
            aria-label="近 15 周每日活跃度"
            onMouseLeave={() => setHoveredDay(null)}
          >
            {heatmapWeeks.map((week, wi) => (
              <div key={week[0]?.date ?? wi} className="hm-col" role="row">
                {week.map((cell) => {
                  const isToday = cell.date === heatmap.endDate;
                  const isActive = hoveredDay?.date === cell.date;
                  return (
                    <button
                      key={cell.date}
                      type="button"
                      role="gridcell"
                      data-level={cell.level}
                      aria-label={`${formatShortDate(cell.date)} 星期${WEEK[cell.weekday]}，活跃分 ${cell.score}`}
                      className={`hm-cell${isToday ? " is-today" : ""}${isActive ? " is-selected" : ""}`}
                      onMouseEnter={() => setHoveredDay(cell)}
                      onFocus={() => setHoveredDay(cell)}
                      onBlur={() => setHoveredDay(null)}
                    />
                  );
                })}
              </div>
            ))}
          </div>

          {/* 卡片内安全定位的明细条：悬停任意格实时展示日期、活跃分与产出摘要，绝不溢出裁切 */}
          <div className="hm-detail" aria-live="polite">
            {hoveredDay ? (
              <>
                <div className="hm-detail-top">
                  <span className="hm-detail-date">
                    {formatShortDate(hoveredDay.date)} · 周{WEEK[hoveredDay.weekday]}
                  </span>
                  <span className="hm-detail-score">{hoveredDay.score} 分</span>
                </div>
                <div className="hm-detail-sub">{summarizeDayCounts(hoveredDay)}</div>
              </>
            ) : (
              <>
                <div className="hm-detail-top">
                  <span className="hm-detail-date">累计活跃分</span>
                  <span className="hm-detail-score">{heatmap.totalScore} 分</span>
                </div>
                <div className="hm-detail-sub">悬停任意日期查看当日协作产出</div>
              </>
            )}
          </div>

          <div className="hm-footer">
            <span className="hm-range">{formatMonthRange(heatmap.startDate, heatmap.endDate)}</span>
            <div className="hm-legend" aria-hidden>
              <span>少</span>
              <span className="hm-legend-dot" data-level="0" />
              <span className="hm-legend-dot" data-level="1" />
              <span className="hm-legend-dot" data-level="2" />
              <span className="hm-legend-dot" data-level="3" />
              <span className="hm-legend-dot" data-level="4" />
              <span>多</span>
            </div>
          </div>
        </aside>

        {/* 中轴：主视觉时钟、问候、名言、5 枚统计胶囊与「进入工作台 →」 */}
        <main className="center">
          <div className="date">{dateStr}</div>
          <div className="clock">
            <span className="t t1">{hh}</span>
            <span className="sep">:</span>
            <span className="t t2">{mm}</span>
            <span className="sep">:</span>
            <span className="t t3">{ss}</span>
          </div>
          <div className="greet">
            {greet}，{username}
          </div>
          <div className="quote">{quote.t}</div>
          <div className="quote-by">—— {quote.a}</div>

          <div className="chips">
            <div className="chip-row">
              <div className="chip c1">
                <span className="c-dot overdue" />
                <b>{overdue}</b> 项任务已逾期
              </div>
              <div className="chip c2">
                <span className="c-dot today" />
                <b>{dueToday}</b> 项任务今日截止
              </div>
              <div className="chip c3">
                <span className="c-dot week" />
                <b>{dueThisWeek}</b> 项任务本周截止
              </div>
            </div>
            <div className="chip-row">
              <div className="chip c4">
                <span className="c-dot doing" />
                <b>{doing}</b> 项任务正在进行中
              </div>
              <div className="chip c5">
                <span className="c-dot plan" />
                今日计划 <b>{plannedToday}</b> 项任务
              </div>
            </div>
          </div>

          <Link className="enter" href="/dashboard">
            进入工作台 →
          </Link>
          <p className="zoom-hint">
            若画面比例偏大或偏小，可按 Ctrl/cmd +/- 调整浏览器缩放倍率
          </p>
        </main>

        {/* 右翼：此刻聚焦 / 进行中项目进度 + 待拍板提案 / 待我审批微角标 */}
        <aside className="wing wing-right" aria-label="此刻聚焦与进行中项目">
          <div className="wing-head">
            <div className="wing-tabs" role="tablist" aria-label="右侧视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "focus"}
                onClick={() => setRightTab("focus")}
                className={`wing-tab${rightTab === "focus" ? " is-active" : ""}`}
              >
                今日聚焦
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "projects"}
                onClick={() => setRightTab("projects")}
                className={`wing-tab${rightTab === "projects" ? " is-active" : ""}`}
              >
                进行中项目
              </button>
            </div>
          </div>

          {showPendingBadges && (
            <div className="wing-alerts">
              {pendingProposalsCount > 0 && (
                <Link href={proposalHref} className="wing-alert-badge is-proposal">
                  <svg
                    viewBox="0 0 24 24"
                    className="wing-alert-icon"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="M12 3l1.9 4.8L18.8 9.7l-4.9 1.9L12 16.5l-1.9-4.9-4.9-1.9 4.9-1.9L12 3z" />
                  </svg>
                  <span>待拍板提案</span>
                  <b>{pendingProposalsCount}</b>
                </Link>
              )}
              {pendingApprovalsCount > 0 && (
                <Link href="/dashboard" className="wing-alert-badge is-approval">
                  <svg
                    viewBox="0 0 24 24"
                    className="wing-alert-icon"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
                    <path d="M9.5 12l1.8 1.8L15 10" />
                  </svg>
                  <span>待我审批</span>
                  <b>{pendingApprovalsCount}</b>
                </Link>
              )}
            </div>
          )}

          {rightTab === "focus" ? (
            focusTasks.length === 0 ? (
              <div className="wing-empty">
                <svg
                  viewBox="0 0 24 24"
                  className="wing-empty-icon"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <circle cx="12" cy="12" r="9" />
                  <path d="M9 12.2l2 2 4-4.2" />
                </svg>
                <span>手头暂无待办任务，节奏正好</span>
              </div>
            ) : (
              <ul className="wing-list">
                {focusTasks.map((task) => (
                  <li key={task.id}>
                    <Link href={task.href} className="wing-task-item">
                      <span className={`wing-urgency-dot is-${task.urgency}`} aria-hidden />
                      <span className="wing-task-body">
                        <span className="wing-task-title">{task.title}</span>
                        <span className="wing-task-meta">
                          <span className="wing-task-proj">{task.projectName}</span>
                          <span className={`wing-task-due is-${task.urgency}`}>
                            {formatDueBadge(task)}
                          </span>
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )
          ) : activeProjects.length === 0 ? (
            <div className="wing-empty">
              <svg
                viewBox="0 0 24 24"
                className="wing-empty-icon"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
              </svg>
              <span>暂无进行中的项目</span>
            </div>
          ) : (
            <ul className="wing-list">
              {activeProjects.map((project) => (
                <li key={project.id}>
                  <Link href={project.href} className="wing-project-item">
                    <div className="wing-project-top">
                      <span className="wing-project-name">{project.name}</span>
                      <span className="wing-project-stat">
                        {project.doneCount}/{project.taskTotal}
                      </span>
                    </div>
                    <div className="wing-progress-track" aria-hidden>
                      <div
                        className="wing-progress-fill"
                        style={{ width: `${project.percent}%` }}
                      />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}
