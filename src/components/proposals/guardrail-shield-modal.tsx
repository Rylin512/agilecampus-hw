"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import type {
  GuardrailStatus,
  PanguAuditStatus,
  ProposalOperation,
  ProposalView,
} from "@/lib/proposals/types";
import { IconAlert, IconCheck, IconShield, IconX } from "./ghost-icons";

const STATUS_LABEL: Record<string, string> = {
  todo: "待办",
  doing: "进行中",
  done: "已完成",
};

const PRIORITY_LABEL: Record<string, string> = {
  low: "低",
  medium: "中",
  high: "高",
};

function shortDate(d?: string | null): string {
  if (!d) return "未设";
  return d.length >= 10 ? d.slice(5, 10) : d;
}

function checkStatusMeta(status: GuardrailStatus): {
  tagClass: string;
  text: string;
} {
  switch (status) {
    case "pass":
      return { tagClass: "ghost-tag--pass", text: "通过" };
    case "warn":
      return { tagClass: "ghost-tag--warn", text: "预警" };
    case "fail":
      return { tagClass: "ghost-tag--fail", text: "拦截" };
  }
}

function panguAuditMeta(status: PanguAuditStatus): {
  tagClass: string;
  text: string;
} {
  switch (status) {
    case "approved":
      return { tagClass: "ghost-tag--accent", text: "盘古已复核" };
    case "flagged":
      return { tagClass: "ghost-tag--fail", text: "盘古风控预警" };
    case "pending":
      return { tagClass: "ghost-tag--neutral", text: "盘古复核中" };
    case "skipped":
      return { tagClass: "ghost-tag--neutral", text: "免复核" };
  }
}

function describeOperation(op: ProposalOperation): {
  badge: string;
  headline: string;
  details: string[];
} {
  switch (op.kind) {
    case "update_task": {
      const details: string[] = [];
      if (op.patch.status && op.patch.status !== op.before?.status) {
        details.push(
          `状态：${STATUS_LABEL[op.before?.status ?? ""] ?? "原状态"} → ${STATUS_LABEL[op.patch.status] ?? op.patch.status}`,
        );
      }
      if (op.patch.dueDate !== undefined && op.patch.dueDate !== op.before?.dueDate) {
        details.push(`截止日：${shortDate(op.before?.dueDate)} → ${shortDate(op.patch.dueDate)}`);
      }
      if (op.patch.startDate !== undefined && op.patch.startDate !== op.before?.startDate) {
        details.push(`开始日：${shortDate(op.before?.startDate)} → ${shortDate(op.patch.startDate)}`);
      }
      if (op.patch.priority && op.patch.priority !== op.before?.priority) {
        details.push(
          `优先级：${PRIORITY_LABEL[op.before?.priority ?? ""] ?? "原"} → ${PRIORITY_LABEL[op.patch.priority] ?? op.patch.priority}`,
        );
      }
      if (
        op.patch.assigneeName !== undefined &&
        op.patch.assigneeName !== op.before?.assigneeName
      ) {
        details.push(
          `负责人：${op.before?.assigneeName ?? "未分配"} → ${op.patch.assigneeName ?? "未分配"}`,
        );
      }
      if (op.patch.completionNote) {
        details.push(`交付说明：${op.patch.completionNote}`);
      }
      return {
        badge: "更新任务",
        headline: op.taskTitle,
        details: details.length > 0 ? details : ["更新任务属性"],
      };
    }
    case "create_task": {
      const details: string[] = [];
      if (op.assigneeName) details.push(`负责人：${op.assigneeName}`);
      if (op.dueDate) details.push(`截止日：${shortDate(op.dueDate)}`);
      if (op.priority) details.push(`优先级：${PRIORITY_LABEL[op.priority] ?? op.priority}`);
      if (op.description) details.push(op.description);
      return {
        badge: "新建任务",
        headline: op.title,
        details,
      };
    }
    case "create_subtask": {
      const details: string[] = [];
      if (op.parentTaskTitle) details.push(`所属任务：${op.parentTaskTitle}`);
      if (op.assigneeName) details.push(`负责人：${op.assigneeName}`);
      if (op.dueDate) details.push(`截止日：${shortDate(op.dueDate)}`);
      return {
        badge: "拆分子任务",
        headline: op.title,
        details,
      };
    }
    case "edit_links":
      return {
        badge: "调整依赖",
        headline: op.predecessorTitle ?? op.predecessorId,
        details: [`新增依赖 ${op.add.length} 条，移除 ${op.remove.length} 条`],
      };
    case "end_resource":
      return {
        badge: "释放算力",
        headline: op.resourceName,
        details: ["结束当前算力/设备占用记录，释放给团队队列"],
      };
    case "upload_attachment":
      return {
        badge: "归档附件",
        headline: op.filename,
        details: op.taskTitle ? [`挂载至任务：${op.taskTitle}`] : [],
      };
    case "create_skill_draft":
      return {
        badge: "沉淀 Skill",
        headline: op.name,
        details: [op.description],
      };
  }
}

export function GuardrailShieldModal({
  proposal,
  busy = false,
  onClose,
  onCommit,
  onReject,
}: {
  proposal: ProposalView;
  busy?: boolean;
  onClose: () => void;
  onCommit?: (proposalId: string) => void;
  onReject?: (proposalId: string) => void;
}) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  if (typeof document === "undefined") return null;

  const { guardrailReport } = proposal;
  const audit = panguAuditMeta(proposal.panguAuditStatus);
  const canDecide = proposal.status === "pending" && Boolean(onCommit || onReject);

  return createPortal(
    <div
      className="ghost-shield-backdrop ac-backdrop-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ghost-shield-title"
      onClick={onClose}
    >
      <div
        className="ghost-shield-modal ac-dialog-panel ac-modal-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部标题栏 */}
        <div className="flex items-start justify-between gap-3 px-6 pb-3 pt-5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                aria-hidden
                className="ghost-shield-icon grid h-7 w-7 shrink-0 place-items-center rounded-full"
              >
                <IconShield className="h-3.5 w-3.5" />
              </span>
              <span
                id="ghost-shield-title"
                className="font-display text-base font-semibold text-ink-heading"
              >
                防幻觉 6 维确定性护栏体检
              </span>
              <span
                className={`ghost-tag ${
                  guardrailReport.passed ? "ghost-tag--pass" : "ghost-tag--fail"
                }`}
              >
                {guardrailReport.scoreText}
              </span>
            </div>
            <p className="mt-2 text-sm font-medium text-ink">{proposal.title}</p>
            <p className="mt-0.5 text-xs text-ink-faint">
              来源：{proposal.agentLabel}
              {proposal.projectName ? ` · ${proposal.projectName}` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭体检弹窗"
            className="ghost-shield-close grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition-colors"
          >
            <IconX className="h-4 w-4" />
          </button>
        </div>

        {/* 滚动内容区 */}
        <div className="ghost-shield-body min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-3">
          {/* 1. 6 维确定性校验清单 */}
          <section>
            <h4 className="mb-2.5 text-xs font-semibold tracking-wide text-ink-soft">
              确定性护栏校验清单（{guardrailReport.checks.length} 项）
            </h4>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {guardrailReport.checks.map((item) => {
                const meta = checkStatusMeta(item.status);
                return (
                  <div
                    key={item.key}
                    className="ghost-shield-item flex flex-col gap-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-ink">{item.label}</span>
                      <span className={`ghost-tag ${meta.tagClass}`}>
                        {item.status === "pass" ? (
                          <IconCheck className="h-3 w-3 shrink-0" />
                        ) : item.status === "warn" ? (
                          <IconAlert className="h-3 w-3 shrink-0" />
                        ) : (
                          <IconX className="h-3 w-3 shrink-0" />
                        )}
                        <span>{meta.text}</span>
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-ink-soft">{item.detail}</p>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 2. 盘古研判说明 */}
          <section className="ghost-shield-item space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-ink">盘古大模型复核研判</h4>
              <span className={`ghost-tag ${audit.tagClass}`}>{audit.text}</span>
            </div>
            {proposal.panguAuditNote && (
              <p className="text-xs leading-relaxed text-ink">{proposal.panguAuditNote}</p>
            )}
            {proposal.reasoning && (
              <p className="text-xs leading-relaxed text-ink-soft">{proposal.reasoning}</p>
            )}
          </section>

          {/* 3. 待执行原子操作列表 */}
          <section>
            <h4 className="mb-2.5 text-xs font-semibold tracking-wide text-ink-soft">
              原子变更操作明细（{proposal.operations.length} 项）
            </h4>
            <ul className="space-y-2.5">
              {proposal.operations.map((op, idx) => {
                const desc = describeOperation(op);
                return (
                  <li
                    key={`${op.kind}-${idx}`}
                    className="ghost-shield-item space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="ghost-tag ghost-tag--neutral">{desc.badge}</span>
                      <span className="text-xs font-semibold text-ink">{desc.headline}</span>
                    </div>
                    {desc.details.length > 0 && (
                      <div className="space-y-0.5 pl-0.5 text-xs text-ink-soft">
                        {desc.details.map((line, lineIdx) => (
                          <p key={lineIdx} className="leading-relaxed">
                            · {line}
                          </p>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        {/* 底部操作栏 */}
        <div className="ghost-shield-footer flex flex-wrap items-center justify-between gap-3 px-6 py-4">
          <span className="text-xs text-ink-faint">
            {guardrailReport.passed
              ? "硬约束校验已通过，落库后 30 秒内支持一键回滚"
              : "存在未通过的硬约束拦截项，已禁用一键落库"}
          </span>
          <div className="flex items-center gap-2">
            {canDecide && onReject && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onReject(proposal.id)}
                className="ac-btn-ghost px-3.5 py-2 text-xs hover:text-high"
              >
                忽略
              </button>
            )}
            {canDecide && onCommit && (
              <button
                type="button"
                disabled={busy || !guardrailReport.passed}
                title={
                  guardrailReport.passed
                    ? "采纳并安全落库"
                    : "存在失败的护栏校验项，暂不可一键落库"
                }
                onClick={() => onCommit(proposal.id)}
                className="ac-btn px-4 py-2 text-xs"
              >
                {busy ? "落库中…" : "采纳落库"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
