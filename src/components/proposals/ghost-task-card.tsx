"use client";

import Link from "next/link";
import type {
  PanguAuditStatus,
  ProposalOperation,
  ProposalSource,
  ProposalView,
} from "@/lib/proposals/types";
import { IconChat, IconRadar, IconShield, IconTerminal } from "./ghost-icons";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUS_LABEL: Record<string, string> = {
  todo: "待办",
  doing: "进行中",
  done: "已完成",
};

const PRIORITY_LABEL: Record<string, string> = {
  low: "低优",
  medium: "中优",
  high: "高优",
};

function shortDate(d?: string | null): string {
  if (!d) return "未设";
  return d.length >= 10 ? d.slice(5, 10) : d;
}

/** 来源纯文字（无 Emoji） */
export function formatSourceText(source: ProposalSource, agentLabel: string): string {
  if (source === "mcp_external") {
    const clean = agentLabel.replace(/\s*via\s*MCP/i, "").trim();
    return `MCP · ${clean || "外部 Agent"}`;
  }
  if (source === "bot_watch") return "盘古守望";
  return "群聊捕捉";
}

/** 来源单色细线图标 */
export function ProposalSourceIcon({
  source,
  className = "h-3 w-3 shrink-0",
}: {
  source: ProposalSource;
  className?: string;
}) {
  if (source === "mcp_external") return <IconTerminal className={className} />;
  if (source === "bot_watch") return <IconRadar className={className} />;
  return <IconChat className={className} />;
}

function panguAuditShortText(status: PanguAuditStatus): string {
  switch (status) {
    case "approved":
      return "已复核";
    case "flagged":
      return "需关注";
    case "pending":
      return "复核中";
    case "skipped":
      return "免复核";
  }
}

/** 提取提案涉及的所有真实任务 ID（用于悬停幽灵卡高亮同看板受影响卡片） */
export function getProposalAffectedTaskIds(proposal: ProposalView): string[] {
  const ids = new Set<string>();
  if (proposal.triggerTaskId) ids.add(proposal.triggerTaskId);
  for (const op of proposal.operations) {
    if (op.kind === "update_task") ids.add(op.taskId);
    else if (op.kind === "create_subtask") ids.add(op.parentTaskId);
    else if (op.kind === "edit_links") {
      ids.add(op.predecessorId);
      for (const id of op.add) ids.add(id);
      for (const id of op.remove) ids.add(id);
    } else if (op.kind === "upload_attachment") {
      ids.add(op.taskId);
    }
  }
  return Array.from(ids);
}

/** 推算幽灵卡在看板「按状态分组」时应落入的列 key */
export function getProposalTargetStatusColumn(
  proposal: ProposalView,
): "todo" | "doing" | "done" {
  for (const op of proposal.operations) {
    if (op.kind === "update_task") {
      if (op.patch.status) return op.patch.status;
      if (
        op.before?.status === "todo" ||
        op.before?.status === "doing" ||
        op.before?.status === "done"
      ) {
        return op.before.status;
      }
    }
    if (op.kind === "create_task") {
      return op.status ?? "todo";
    }
  }
  return "todo";
}

/** 将 operations 合并为单行中性摘要（用中点「·」串联，无彩色堆叠药丸） */
export function formatDiffSummaryLine(operations: ProposalOperation[]): string {
  const parts: string[] = [];
  let subtaskCount = 0;

  for (const op of operations) {
    if (op.kind === "update_task") {
      if (op.patch.dueDate !== undefined && op.patch.dueDate !== op.before?.dueDate) {
        parts.push(`${shortDate(op.before?.dueDate)} → ${shortDate(op.patch.dueDate)}`);
      }
      if (op.patch.status && op.patch.status !== op.before?.status) {
        parts.push(
          `${STATUS_LABEL[op.before?.status ?? ""] ?? "原态"} → ${STATUS_LABEL[op.patch.status] ?? op.patch.status}`,
        );
      }
      if (op.patch.priority && op.patch.priority !== op.before?.priority) {
        parts.push(
          `${PRIORITY_LABEL[op.before?.priority ?? ""] ?? "原优"} → ${PRIORITY_LABEL[op.patch.priority] ?? op.patch.priority}`,
        );
      }
      if (
        op.patch.assigneeName !== undefined &&
        op.patch.assigneeName !== op.before?.assigneeName
      ) {
        parts.push(`负责人 → ${op.patch.assigneeName ?? "未分配"}`);
      }
    } else if (op.kind === "create_task") {
      parts.push("新建任务");
      if (op.dueDate) parts.push(`截止 ${shortDate(op.dueDate)}`);
      if (op.assigneeName) parts.push(`@${op.assigneeName}`);
    } else if (op.kind === "create_subtask") {
      subtaskCount += 1;
    } else if (op.kind === "end_resource") {
      parts.push(`释放 ${op.resourceName}`);
    } else if (op.kind === "edit_links") {
      parts.push(`依赖 +${op.add.length}/-${op.remove.length}`);
    } else if (op.kind === "upload_attachment") {
      parts.push(`附件 ${op.filename}`);
    } else if (op.kind === "create_skill_draft") {
      parts.push("沉淀 Skill");
    }
  }

  if (subtaskCount > 0) {
    parts.push(`+${subtaskCount} 子任务`);
  }

  return parts.join(" · ");
}

/** 计算体检简短分数与告警级别 */
export function getShieldSummary(proposal: ProposalView): {
  label: string;
  severity: "pass" | "warn" | "fail";
} {
  const checks = proposal.guardrailReport.checks;
  const total = checks.length || 6;
  const passedCount = checks.filter((c) => c.status === "pass").length;
  const hasFail = !proposal.guardrailReport.passed || checks.some((c) => c.status === "fail");
  const hasWarn = checks.some((c) => c.status === "warn");

  return {
    label: `${passedCount}/${total} 体检`,
    severity: hasFail ? "fail" : hasWarn ? "warn" : "pass",
  };
}

export function GhostTaskCard({
  proposal,
  busy = false,
  collapsing = false,
  onInspect,
  onCommit,
  onReject,
  onHoverChange,
}: {
  proposal: ProposalView;
  busy?: boolean;
  collapsing?: boolean;
  onInspect: (proposal: ProposalView) => void;
  onCommit: (proposalId: string) => void;
  onReject: (proposalId: string) => void;
  onHoverChange?: (affectedTaskIds: string[]) => void;
}) {
  const sourceText = formatSourceText(proposal.source, proposal.agentLabel);
  const auditText = panguAuditShortText(proposal.panguAuditStatus);
  const diffSummary = formatDiffSummaryLine(proposal.operations);
  const shield = getShieldSummary(proposal);
  const isFlagged =
    !proposal.guardrailReport.passed || proposal.panguAuditStatus === "flagged";

  return (
    <article
      data-ghost-proposal-id={proposal.id}
      onMouseEnter={() => onHoverChange?.(getProposalAffectedTaskIds(proposal))}
      onMouseLeave={() => onHoverChange?.([])}
      className={`ghost-card glass-card-readable text-xs ${
        isFlagged ? "ghost-card--flagged" : ""
      } ${collapsing ? "ghost-card--collapsing" : ""}`}
    >
      {/* 第 1 层：去药丸极简眉标，单行两端对齐，窄屏不换行 */}
      <div className="flex items-center justify-between gap-2 whitespace-nowrap">
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-ink-soft">
          <ProposalSourceIcon source={proposal.source} className="h-3 w-3 shrink-0" />
          <span className="truncate">{sourceText}</span>
        </span>
        <span
          className={`shrink-0 text-[11px] ${
            proposal.panguAuditStatus === "flagged" ? "text-high" : "text-ink-faint"
          }`}
        >
          {auditText}
        </span>
      </div>

      {/* 第 2 层：标题（最多 2 行）+ 单行极淡中性灰 Diff 摘要条 —— 真实提案点击进详情页，演示假数据直接开体检弹窗防 404 */}
      {UUID_RE.test(proposal.id) ? (
        <Link
          href={`/projects/${proposal.projectId}/proposals/${proposal.id}`}
          onPointerDown={(e) => e.stopPropagation()}
          className="group/ghost-link mt-1.5 block focus:outline-none"
          title="点击查看并编辑幽灵提案详情"
        >
          <p className="line-clamp-2 text-[13px] font-medium leading-snug text-ink transition-colors group-hover/ghost-link:text-primary">
            {proposal.title}
          </p>
          {diffSummary && (
            <p className="ghost-diff-strip mt-2" title={diffSummary}>
              {diffSummary}
            </p>
          )}
        </Link>
      ) : (
        <button
          type="button"
          onClick={() => onInspect(proposal)}
          onPointerDown={(e) => e.stopPropagation()}
          className="group/ghost-link mt-1.5 block w-full text-left focus:outline-none"
          title="点击查看 6 维确定性护栏体检"
        >
          <p className="line-clamp-2 text-[13px] font-medium leading-snug text-ink transition-colors group-hover/ghost-link:text-primary">
            {proposal.title}
          </p>
          {diffSummary && (
            <p className="ghost-diff-strip mt-2" title={diffSummary}>
              {diffSummary}
            </p>
          )}
        </button>
      )}

      {/* 第 3 层：体检与操作合体底栏 */}
      <div
        className="mt-2.5 flex items-center justify-between gap-2 border-t border-line/70 pt-2"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => onInspect(proposal)}
          className="ghost-shield-trigger"
          title={proposal.guardrailReport.scoreText}
        >
          <IconShield className="h-3 w-3 shrink-0" />
          <span>{shield.label}</span>
          {shield.severity === "warn" && (
            <span className="ghost-dot ghost-dot--warn" aria-label="存在预警项" />
          )}
          {shield.severity === "fail" && (
            <span className="ghost-dot ghost-dot--fail" aria-label="存在拦截项" />
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={busy || !proposal.guardrailReport.passed}
            onClick={() => onCommit(proposal.id)}
            title={
              proposal.guardrailReport.passed
                ? "采纳并安全落库"
                : "存在护栏拦截项，请点击体检查看详情"
            }
            className="ghost-btn ghost-btn--soft-primary px-2 py-0.5 text-[11px]"
          >
            {busy ? "落库中…" : "采纳"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onReject(proposal.id)}
            className="ghost-btn ghost-btn--ghost px-1.5 py-0.5 text-[11px]"
          >
            忽略
          </button>
        </div>
      </div>
    </article>
  );
}
