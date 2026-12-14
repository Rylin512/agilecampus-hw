"use client";

import type { ProposalView } from "@/lib/proposals/types";
import {
  IconBoardPush,
  IconCheck,
  IconLayers,
  IconShield,
  IconSpark,
  IconUndo,
} from "./ghost-icons";

function extractAmbientSummary(proposal: ProposalView): {
  taskTitle: string;
  metaText: string;
  hasSkillDraft: boolean;
} {
  const meta: string[] = [];
  let taskTitle = proposal.title;
  let hasSkillDraft = false;

  for (const op of proposal.operations) {
    if (op.kind === "create_task") {
      taskTitle = op.title;
      if (op.assigneeName) meta.push(`@${op.assigneeName}`);
      if (op.dueDate) meta.push(`截止 ${op.dueDate.slice(5, 10)}`);
    } else if (op.kind === "create_subtask") {
      taskTitle = op.title;
      if (op.assigneeName) meta.push(`@${op.assigneeName}`);
      if (op.dueDate) meta.push(`截止 ${op.dueDate.slice(5, 10)}`);
    } else if (op.kind === "create_skill_draft") {
      hasSkillDraft = true;
    }
  }

  return { taskTitle, metaText: meta.join(" · "), hasSkillDraft };
}

export function BubbleAmbientBar({
  proposal,
  mine,
  busy = false,
  rollbackSec,
  onInspect,
  onCommit,
  onReject,
  onRollback,
}: {
  proposal: ProposalView;
  mine: boolean;
  busy?: boolean;
  rollbackSec?: number | null;
  onInspect: (proposal: ProposalView) => void;
  onCommit: (proposalId: string) => void;
  onReject: (proposalId: string) => void;
  onRollback?: (proposalId: string) => void;
}) {
  const { taskTitle, metaText, hasSkillDraft } = extractAmbientSummary(proposal);
  const isPureSkillDraft =
    hasSkillDraft && proposal.operations.every((op) => op.kind === "create_skill_draft");
  const isPending = proposal.status === "pending";
  const isCommitted = proposal.status === "committed";
  const isRejected = proposal.status === "rejected";

  return (
    <div className={`flex min-w-0 ${mine ? "justify-end" : "justify-start"}`}>
      <div className="ghost-ambient-bar glass-card-readable max-w-[88%] text-xs">
        {/* 第 1 行：极简捕捉摘要（无彩色药丸与 Emoji） */}
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-ink-soft">
            <IconSpark className="h-3 w-3 shrink-0" />
            <span>{isPureSkillDraft ? "捕捉到团队共识" : "捕捉到口头分工"}</span>
          </span>
          <span className="text-ink-faint">·</span>
          <span className="min-w-0 truncate text-xs font-medium text-ink" title={taskTitle}>
            {taskTitle}
          </span>
          {metaText && <span className="text-[11px] text-ink-faint">· {metaText}</span>}
          {/* 沉淀为团队 Skill 轻标签 */}
          <span
            className={`ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] ${
              hasSkillDraft ? "text-primary" : "text-ink-faint"
            }`}
            title="支持将高频分工与共识沉淀为团队项目 Skill"
          >
            <IconLayers className="h-3 w-3 shrink-0" />
            <span>沉淀为项目 Skill</span>
          </span>
        </div>

        {proposal.skillArchiveTarget && (
          <p
            className="mt-1 flex items-center gap-1 text-[11px] text-ink-faint"
            title={`归档至：${proposal.skillArchiveTarget}`}
          >
            <IconLayers className="h-3 w-3 shrink-0" />
            <span className="truncate">归档至：{proposal.skillArchiveTarget}</span>
          </p>
        )}

        {/* 第 2 行：紧凑操作栏 */}
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {isPending ? (
            <>
              <button
                type="button"
                disabled={busy || !proposal.guardrailReport.passed}
                onClick={() => onCommit(proposal.id)}
                title={
                  proposal.guardrailReport.passed
                    ? isPureSkillDraft
                      ? "批准沉淀并写入项目 SKILL.md"
                      : "一键创建任务并上看板"
                    : "存在护栏拦截项，请查看详情"
                }
                className="ghost-btn ghost-btn--soft-primary px-2 py-0.5 text-[11px]"
              >
                <IconBoardPush className="h-3 w-3 shrink-0" />
                <span>
                  {busy
                    ? isPureSkillDraft
                      ? "沉淀中…"
                      : "上看板中…"
                    : isPureSkillDraft
                      ? "批准沉淀"
                      : "一键上看板"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onInspect(proposal)}
                className="ghost-btn ghost-btn--ghost px-1.5 py-0.5 text-[11px]"
              >
                <IconShield className="h-3 w-3 shrink-0" />
                <span>详情</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onReject(proposal.id)}
                className="ghost-btn ghost-btn--ghost px-1.5 py-0.5 text-[11px]"
              >
                忽略
              </button>
            </>
          ) : isCommitted ? (
            <>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-soft">
                <IconCheck className="h-3 w-3 shrink-0" />
                <span>{isPureSkillDraft ? "已沉淀" : "已上看板"}</span>
              </span>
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
            </>
          ) : isRejected ? (
            <span className="text-[11px] text-ink-faint">已忽略</span>
          ) : (
            <span className="text-[11px] text-ink-faint">已回滚</span>
          )}
        </div>
      </div>
    </div>
  );
}
