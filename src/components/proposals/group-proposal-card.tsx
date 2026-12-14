"use client";

import type { ProposalView } from "@/lib/proposals/types";
import {
  ProposalSourceIcon,
  formatDiffSummaryLine,
  formatSourceText,
  getShieldSummary,
} from "./ghost-task-card";
import { IconCheck, IconLayers, IconShield, IconUndo } from "./ghost-icons";

export function GroupProposalCard({
  proposal,
  busy = false,
  rollbackSec,
  onInspect,
  onCommit,
  onReject,
  onRollback,
}: {
  proposal: ProposalView;
  busy?: boolean;
  rollbackSec?: number | null;
  onInspect: (proposal: ProposalView) => void;
  onCommit: (proposalId: string) => void;
  onReject: (proposalId: string) => void;
  onRollback?: (proposalId: string) => void;
}) {
  const sourceText = formatSourceText(proposal.source, proposal.agentLabel);
  const diffSummary = formatDiffSummaryLine(proposal.operations);
  const shield = getShieldSummary(proposal);
  const isPending = proposal.status === "pending";
  const isCommitted = proposal.status === "committed";
  const isRejected = proposal.status === "rejected";

  return (
    <div className="flex min-w-0 justify-start">
      <article
        data-group-proposal-id={proposal.id}
        className="ghost-group-card glass-card-readable min-w-0 text-xs"
      >
        {/* 顶部紧凑一行：来源 + 体检通过摘要 */}
        <div className="flex items-center justify-between gap-2 whitespace-nowrap">
          <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-ink-soft">
            <ProposalSourceIcon source={proposal.source} className="h-3 w-3 shrink-0" />
            <span className="truncate">{sourceText}</span>
            {proposal.projectName && (
              <span className="truncate font-normal text-ink-faint">
                · {proposal.projectName}
              </span>
            )}
          </span>
          <button
            type="button"
            onClick={() => onInspect(proposal)}
            className="ghost-shield-trigger shrink-0"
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
        </div>

        {/* 标题 + 简短说明 + 单行中性 Diff 条 */}
        <p className="mt-1.5 line-clamp-2 text-[13px] font-medium leading-snug text-ink">
          {proposal.title}
        </p>
        {(proposal.panguAuditNote || proposal.reasoning) && (
          <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-ink-soft">
            {proposal.panguAuditNote ?? proposal.reasoning}
          </p>
        )}
        {diffSummary && (
          <p className="ghost-diff-strip mt-2" title={diffSummary}>
            {diffSummary}
          </p>
        )}
        {proposal.skillArchiveTarget && (
          <p
            className="mt-1.5 flex items-center gap-1.5 text-[11px] text-ink-soft"
            title={`归档至：${proposal.skillArchiveTarget}`}
          >
            <IconLayers className="h-3 w-3 shrink-0 text-ink-faint" />
            <span className="truncate">归档至：{proposal.skillArchiveTarget}</span>
          </p>
        )}

        {/* 底部克制操作栏 */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-line/70 pt-2">
          {isPending ? (
            <>
              <button
                type="button"
                onClick={() => onInspect(proposal)}
                className="ghost-btn ghost-btn--ghost px-1.5 py-0.5 text-[11px]"
              >
                <IconShield className="h-3 w-3 shrink-0" />
                <span>体检详情</span>
              </button>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={busy || !proposal.guardrailReport.passed}
                  onClick={() => onCommit(proposal.id)}
                  title={
                    proposal.guardrailReport.passed
                      ? "批准并安全落库"
                      : "存在护栏拦截项，请点击体检详情查看"
                  }
                  className="ghost-btn ghost-btn--soft-primary px-2.5 py-0.5 text-[11px]"
                >
                  {busy ? "落库中…" : "批准落库"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onReject(proposal.id)}
                  className="ghost-btn ghost-btn--ghost-danger px-2 py-0.5 text-[11px]"
                >
                  驳回
                </button>
              </div>
            </>
          ) : isCommitted ? (
            <>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-soft">
                <IconCheck className="h-3 w-3 shrink-0" />
                <span>
                  已批准落库
                  {proposal.decidedByName ? ` · ${proposal.decidedByName}` : ""}
                </span>
              </span>
              <div className="flex items-center gap-1">
                {rollbackSec != null && rollbackSec > 0 && onRollback && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRollback(proposal.id)}
                    className="ghost-btn ghost-btn--soft-primary px-2 py-0.5 text-[11px]"
                  >
                    <IconUndo className="h-3 w-3 shrink-0" />
                    <span>回滚 ({rollbackSec}s)</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onInspect(proposal)}
                  className="ghost-btn ghost-btn--ghost px-1.5 py-0.5 text-[11px]"
                >
                  详情
                </button>
              </div>
            </>
          ) : isRejected ? (
            <>
              <span className="text-[11px] text-ink-faint">已驳回</span>
              <button
                type="button"
                onClick={() => onInspect(proposal)}
                className="ghost-btn ghost-btn--ghost px-1.5 py-0.5 text-[11px]"
              >
                详情
              </button>
            </>
          ) : (
            <span className="text-[11px] text-ink-faint">已回滚</span>
          )}
        </div>
      </article>
    </div>
  );
}
