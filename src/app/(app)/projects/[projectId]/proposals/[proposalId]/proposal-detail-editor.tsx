"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatDateTime } from "@/lib/time";
import { PRIORITY_BADGE, PRIORITY_TEXT, STATUS_BADGE, STATUS_TEXT } from "@/lib/task-constants";
import {
  DRAFT_PARENT_TASK_ID,
  type ProposalOperation,
  type ProposalView,
} from "@/lib/proposals/types";
import {
  formatSourceText,
  getShieldSummary,
  ProposalSourceIcon,
} from "@/components/proposals/ghost-task-card";
import { GuardrailShieldModal } from "@/components/proposals/guardrail-shield-modal";
import { IconShield } from "@/components/proposals/ghost-icons";
import "@/components/proposals/ghost-ui.css";

type BaseTask = {
  id: string;
  parentTaskId: string | null;
  title: string;
  description: string | null;
  status: "todo" | "doing" | "done";
  priority: "low" | "medium" | "high";
  assigneeId: string | null;
  assigneeName: string | null;
  milestoneId: string | null;
  startDate: string | null;
  dueDate: string | null;
  createdAt: string;
  updatedAt: string;
};

type DraftSubtask = {
  key: string;
  title: string;
  priority: "low" | "medium" | "high";
  assigneeId: string;
  dueDate: string;
};

type DraftTaskFields = {
  title: string;
  description: string;
  status: "todo" | "doing" | "done";
  priority: "low" | "medium" | "high";
  assigneeId: string;
  milestoneId: string;
  startDate: string;
  dueDate: string;
};

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function extractInitialFields(
  proposal: ProposalView,
  baseTask: BaseTask | null,
): { mode: "update" | "create" | "other"; fields: DraftTaskFields; subtasks: DraftSubtask[] } {
  const updateOp = proposal.operations.find(
    (op): op is Extract<ProposalOperation, { kind: "update_task" }> => op.kind === "update_task",
  );
  const createOp = proposal.operations.find(
    (op): op is Extract<ProposalOperation, { kind: "create_task" }> => op.kind === "create_task",
  );
  const subOps = proposal.operations.filter(
    (op): op is Extract<ProposalOperation, { kind: "create_subtask" }> =>
      op.kind === "create_subtask",
  );

  const subtasks: DraftSubtask[] = subOps.map((s, idx) => ({
    key: `sub-${idx}-${s.title}`,
    title: s.title,
    priority: s.priority ?? "medium",
    assigneeId: s.assigneeId ?? "",
    dueDate: s.dueDate ?? "",
  }));

  if (updateOp) {
    const p = updateOp.patch;
    return {
      mode: "update",
      fields: {
        title: p.title ?? baseTask?.title ?? updateOp.taskTitle,
        description:
          p.description !== undefined ? (p.description ?? "") : (baseTask?.description ?? ""),
        status: p.status ?? baseTask?.status ?? "todo",
        priority: p.priority ?? baseTask?.priority ?? "medium",
        assigneeId:
          p.assigneeId !== undefined ? (p.assigneeId ?? "") : (baseTask?.assigneeId ?? ""),
        milestoneId:
          p.milestoneId !== undefined ? (p.milestoneId ?? "") : (baseTask?.milestoneId ?? ""),
        startDate:
          p.startDate !== undefined ? (p.startDate ?? "") : (baseTask?.startDate ?? ""),
        dueDate: p.dueDate !== undefined ? (p.dueDate ?? "") : (baseTask?.dueDate ?? ""),
      },
      subtasks,
    };
  }

  if (createOp) {
    return {
      mode: "create",
      fields: {
        title: createOp.title,
        description: createOp.description ?? "",
        status: createOp.status ?? "todo",
        priority: createOp.priority ?? "medium",
        assigneeId: createOp.assigneeId ?? "",
        milestoneId: createOp.milestoneId ?? "",
        startDate: createOp.startDate ?? "",
        dueDate: createOp.dueDate ?? "",
      },
      subtasks,
    };
  }

  return {
    mode: "other",
    fields: {
      title: baseTask?.title ?? proposal.title,
      description: baseTask?.description ?? proposal.reasoning,
      status: baseTask?.status ?? "todo",
      priority: baseTask?.priority ?? "medium",
      assigneeId: baseTask?.assigneeId ?? "",
      milestoneId: baseTask?.milestoneId ?? "",
      startDate: baseTask?.startDate ?? "",
      dueDate: baseTask?.dueDate ?? "",
    },
    subtasks,
  };
}

function deriveLinkSelections(
  proposal: ProposalView,
  targetTaskKey: string,
  basePredecessorIds: string[],
  baseSuccessorIds: string[],
): { predecessorIds: string[]; successorIds: string[] } {
  const predSet = new Set(basePredecessorIds);
  const succSet = new Set(baseSuccessorIds);
  for (const op of proposal.operations) {
    if (op.kind !== "edit_links") continue;
    if (op.predecessorId === targetTaskKey) {
      for (const id of op.remove) succSet.delete(id);
      for (const id of op.add) succSet.add(id);
    } else {
      if (op.remove.includes(targetTaskKey)) predSet.delete(op.predecessorId);
      if (op.add.includes(targetTaskKey)) predSet.add(op.predecessorId);
    }
  }
  return { predecessorIds: [...predSet], successorIds: [...succSet] };
}

function isManagedLinkOp(op: ProposalOperation, targetTaskKey: string): boolean {
  if (op.kind !== "edit_links") return false;
  if (op.predecessorId === targetTaskKey) return true;
  const touchesTarget =
    op.add.includes(targetTaskKey) || op.remove.includes(targetTaskKey);
  const onlyTarget =
    op.add.every((id) => id === targetTaskKey) &&
    op.remove.every((id) => id === targetTaskKey);
  return touchesTarget && onlyTarget;
}

export function ProposalDetailEditor({
  projectId,
  timeZone,
  canWrite,
  initialProposal,
  baseTask,
  members,
  milestones,
  siblingTasks,
  basePredecessorIds,
  baseSuccessorIds,
  existingSubtasks,
  existingAttachments,
  existingComments,
}: {
  projectId: string;
  timeZone: string;
  canWrite: boolean;
  initialProposal: ProposalView;
  baseTask: BaseTask | null;
  members: Array<{ id: string; name: string }>;
  milestones: Array<{ id: string; title: string }>;
  siblingTasks: Array<{ id: string; title: string }>;
  basePredecessorIds: string[];
  baseSuccessorIds: string[];
  existingSubtasks: Array<{
    id: string;
    title: string;
    status: string;
    priority: string;
    assigneeName: string | null;
    dueDate: string | null;
  }>;
  existingAttachments: Array<{
    id: string;
    filename: string;
    size: number;
    uploaderName: string;
    createdAt: string;
  }>;
  existingComments: Array<{
    id: string;
    content: string;
    authorName: string;
    createdAt: string;
  }>;
}) {
  const router = useRouter();
  const [proposal, setProposal] = useState<ProposalView>(initialProposal);
  const initialExtracted = useMemo(
    () => extractInitialFields(initialProposal, baseTask),
    [initialProposal, baseTask],
  );
  const mode = initialExtracted.mode;
  const targetTaskKey = baseTask?.id ?? DRAFT_PARENT_TASK_ID;
  const initialLinks = useMemo(
    () =>
      deriveLinkSelections(
        initialProposal,
        targetTaskKey,
        basePredecessorIds,
        baseSuccessorIds,
      ),
    [initialProposal, targetTaskKey, basePredecessorIds, baseSuccessorIds],
  );

  const [fields, setFields] = useState<DraftTaskFields>(initialExtracted.fields);
  const [draftSubtasks, setDraftSubtasks] = useState<DraftSubtask[]>(initialExtracted.subtasks);
  const [selectedPredecessorIds, setSelectedPredecessorIds] = useState<string[]>(
    initialLinks.predecessorIds,
  );
  const [selectedSuccessorIds, setSelectedSuccessorIds] = useState<string[]>(
    initialLinks.successorIds,
  );
  const [dirty, setDirty] = useState(false);

  // 新增待审子任务表单
  const [newSubTitle, setNewSubTitle] = useState("");
  const [newSubAssignee, setNewSubAssignee] = useState("");
  const [newSubPriority, setNewSubPriority] = useState<"low" | "medium" | "high">("medium");
  const [newSubDue, setNewSubDue] = useState("");

  const [saving, setSaving] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [shieldOpen, setShieldOpen] = useState(false);

  const memberNameById = useMemo(
    () => new Map(members.map((m) => [m.id, m.name])),
    [members],
  );
  const siblingTitleById = useMemo(
    () => new Map(siblingTasks.map((t) => [t.id, t.title])),
    [siblingTasks],
  );

  function togglePredecessor(id: string) {
    setSelectedPredecessorIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
    setDirty(true);
    setFeedback(null);
  }

  function toggleSuccessor(id: string) {
    setSelectedSuccessorIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
    setDirty(true);
    setFeedback(null);
  }

  const isPending = proposal.status === "pending";
  const editable = canWrite && isPending;
  const showTaskForm = mode === "create" || mode === "update" || baseTask !== null;
  const shield = getShieldSummary(proposal);
  const sourceText = formatSourceText(proposal.source, proposal.agentLabel);

  function updateField<K extends keyof DraftTaskFields>(key: K, value: DraftTaskFields[K]) {
    setFields((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
    setFeedback(null);
  }

  function addDraftSubtask() {
    const title = newSubTitle.trim();
    if (!title) return;
    setDraftSubtasks((prev) => [
      ...prev,
      {
        key: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title,
        priority: newSubPriority,
        assigneeId: newSubAssignee,
        dueDate: newSubDue,
      },
    ]);
    setNewSubTitle("");
    setNewSubDue("");
    setDirty(true);
    setFeedback(null);
  }

  function removeDraftSubtask(key: string) {
    setDraftSubtasks((prev) => prev.filter((s) => s.key !== key));
    setDirty(true);
    setFeedback(null);
  }

  function buildNextOperations(): ProposalOperation[] {
    const primaryOpIndex = proposal.operations.findIndex(
      (op) => op.kind === "update_task" || op.kind === "create_task",
    );
    const primaryOp = primaryOpIndex >= 0 ? proposal.operations[primaryOpIndex] : null;
    const assigneeId = fields.assigneeId || null;
    const assigneeName = assigneeId ? (memberNameById.get(assigneeId) ?? null) : null;
    const milestoneId = fields.milestoneId || null;
    const startDate = fields.startDate || null;
    const dueDate = fields.dueDate || null;

    // 保留除当前编辑的主操作、本任务子任务与本任务前/后置依赖外的所有其他操作（防止多任务提案丢失其余任务）
    const nextOps: ProposalOperation[] = [];
    for (let i = 0; i < proposal.operations.length; i++) {
      const op = proposal.operations[i];
      if (op.kind === "create_subtask") continue;
      if (showTaskForm && isManagedLinkOp(op, targetTaskKey)) continue;
      if (i === primaryOpIndex && op.kind === "update_task") {
        nextOps.push({
          ...op,
          taskTitle: fields.title.trim() || op.taskTitle,
          patch: {
            ...op.patch,
            title: fields.title.trim() || op.taskTitle,
            description: fields.description,
            status: fields.status,
            priority: fields.priority,
            assigneeId,
            assigneeName,
            milestoneId,
            startDate,
            dueDate,
          },
        });
      } else if (i === primaryOpIndex && op.kind === "create_task") {
        nextOps.push({
          ...op,
          title: fields.title.trim() || op.title,
          description: fields.description || null,
          status: fields.status,
          priority: fields.priority,
          assigneeId,
          assigneeName,
          milestoneId,
          startDate,
          dueDate,
        });
      } else {
        nextOps.push(op);
      }
    }

    if (primaryOpIndex === -1 && baseTask) {
      // 原提案仅含子任务等操作、未修改父任务时：若用户顺手改了父任务字段，自动合成一条 update_task
      const nextTitle = fields.title.trim() || baseTask.title;
      const changed =
        nextTitle !== baseTask.title ||
        fields.description !== (baseTask.description ?? "") ||
        fields.status !== baseTask.status ||
        fields.priority !== baseTask.priority ||
        assigneeId !== baseTask.assigneeId ||
        milestoneId !== baseTask.milestoneId ||
        startDate !== baseTask.startDate ||
        dueDate !== baseTask.dueDate;
      if (changed) {
        nextOps.unshift({
          kind: "update_task",
          taskId: baseTask.id,
          taskTitle: nextTitle,
          expectedUpdatedAt: baseTask.updatedAt,
          before: {
            status: baseTask.status,
            priority: baseTask.priority,
            assigneeId: baseTask.assigneeId,
            assigneeName: baseTask.assigneeName,
            startDate: baseTask.startDate,
            dueDate: baseTask.dueDate,
          },
          patch: {
            title: nextTitle,
            description: fields.description,
            status: fields.status,
            priority: fields.priority,
            assigneeId,
            assigneeName,
            milestoneId,
            startDate,
            dueDate,
          },
        });
      }
    }

    if (showTaskForm) {
      const parentTaskId =
        primaryOp?.kind === "update_task"
          ? (baseTask?.id ?? primaryOp.taskId)
          : primaryOp?.kind === "create_task"
            ? DRAFT_PARENT_TASK_ID
            : (baseTask?.id ?? DRAFT_PARENT_TASK_ID);

      for (const sub of draftSubtasks) {
        const subAssigneeId = sub.assigneeId || null;
        nextOps.push({
          kind: "create_subtask",
          parentTaskId,
          parentTaskTitle: fields.title.trim() || baseTask?.title,
          title: sub.title,
          priority: sub.priority,
          assigneeId: subAssigneeId,
          assigneeName: subAssigneeId ? (memberNameById.get(subAssigneeId) ?? null) : null,
          dueDate: sub.dueDate || null,
        });
      }

      // 前置 / 后置依赖变更 → 转为标准 edit_links 供 6 维护栏 DAG 成环检测与原子落库/回滚
      const baseSuccSet = new Set(baseSuccessorIds);
      const nextSuccSet = new Set(selectedSuccessorIds);
      const addSucc = [...nextSuccSet].filter((id) => !baseSuccSet.has(id));
      const remSucc = [...baseSuccSet].filter((id) => !nextSuccSet.has(id));
      if (addSucc.length > 0 || remSucc.length > 0) {
        nextOps.push({
          kind: "edit_links",
          predecessorId: targetTaskKey,
          predecessorTitle: fields.title.trim() || baseTask?.title,
          add: addSucc,
          remove: remSucc,
        });
      }

      const basePredSet = new Set(basePredecessorIds);
      const nextPredSet = new Set(selectedPredecessorIds);
      for (const pid of nextPredSet) {
        if (!basePredSet.has(pid)) {
          nextOps.push({
            kind: "edit_links",
            predecessorId: pid,
            predecessorTitle: siblingTitleById.get(pid),
            add: [targetTaskKey],
            remove: [],
          });
        }
      }
      for (const pid of basePredSet) {
        if (!nextPredSet.has(pid)) {
          nextOps.push({
            kind: "edit_links",
            predecessorId: pid,
            predecessorTitle: siblingTitleById.get(pid),
            add: [],
            remove: [targetTaskKey],
          });
        }
      }
    }

    return nextOps;
  }

  const otherOperations = useMemo(() => {
    const primaryOpIndex = proposal.operations.findIndex(
      (op) => op.kind === "update_task" || op.kind === "create_task",
    );
    return proposal.operations.filter(
      (op, idx) =>
        idx !== primaryOpIndex &&
        op.kind !== "create_subtask" &&
        !(showTaskForm && isManagedLinkOp(op, targetTaskKey)),
    );
  }, [proposal.operations, showTaskForm, targetTaskKey]);

  async function saveDraft(): Promise<ProposalView | null> {
    if (!editable || saving) return null;
    if (showTaskForm && !fields.title.trim()) {
      setFeedback({ kind: "error", text: "任务标题不能为空" });
      return null;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const nextOps = buildNextOperations();
      const res = await fetch(`/api/proposals/${encodeURIComponent(proposal.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operations: nextOps }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        proposal?: ProposalView;
        error?: string;
      };
      if (!res.ok || !json.proposal) {
        setFeedback({ kind: "error", text: json.error || `保存失败（HTTP ${res.status}）` });
        return null;
      }
      setProposal(json.proposal);
      setDirty(false);
      setFeedback({
        kind: json.proposal.guardrailReport.passed ? "ok" : "error",
        text: json.proposal.guardrailReport.passed
          ? `已保存并完成 6 维护栏复检：${json.proposal.guardrailReport.scoreText}`
          : `已保存，但护栏存在拦截项：${json.proposal.guardrailReport.scoreText}`,
      });
      return json.proposal;
    } catch {
      setFeedback({ kind: "error", text: "网络异常，保存失败" });
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function resetToAiDefault() {
    if (!editable || saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/proposals/${encodeURIComponent(proposal.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resetToOriginal: true }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        proposal?: ProposalView;
        error?: string;
      };
      if (!res.ok || !json.proposal) {
        setFeedback({ kind: "error", text: json.error || "恢复 AI 原始方案失败" });
        return;
      }
      setProposal(json.proposal);
      const restored = extractInitialFields(json.proposal, baseTask);
      const restoredLinks = deriveLinkSelections(
        json.proposal,
        targetTaskKey,
        basePredecessorIds,
        baseSuccessorIds,
      );
      setFields(restored.fields);
      setDraftSubtasks(restored.subtasks);
      setSelectedPredecessorIds(restoredLinks.predecessorIds);
      setSelectedSuccessorIds(restoredLinks.successorIds);
      setDirty(false);
      setFeedback({
        kind: "ok",
        text: `已恢复为 AI 原始方案，并重跑 6 维护栏：${json.proposal.guardrailReport.scoreText}`,
      });
    } catch {
      setFeedback({ kind: "error", text: "网络异常，恢复失败" });
    } finally {
      setSaving(false);
    }
  }

  async function handleDecide(action: "commit" | "reject" | "rollback") {
    if (deciding || saving) return;
    let latestProposal = proposal;
    if (action === "commit" && dirty) {
      const saved = await saveDraft();
      if (!saved) return;
      latestProposal = saved;
      if (!saved.guardrailReport.passed) {
        setShieldOpen(true);
        return;
      }
    }
    setDeciding(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/proposals/${encodeURIComponent(latestProposal.id)}/decide`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, channel: "board_ghost" }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        proposal?: ProposalView;
        error?: string;
      };
      if (!res.ok || !json.proposal) {
        setFeedback({ kind: "error", text: json.error || `操作失败（HTTP ${res.status}）` });
        return;
      }
      setProposal(json.proposal);
      setShieldOpen(false);
      if (action === "commit") {
        setFeedback({
          kind: "ok",
          text: "提案已安全落库！可点击右侧「一键回滚」撤回，或返回项目看板查看。",
        });
      } else if (action === "rollback") {
        const restored = extractInitialFields(json.proposal, baseTask);
        const restoredLinks = deriveLinkSelections(
          json.proposal,
          targetTaskKey,
          basePredecessorIds,
          baseSuccessorIds,
        );
        setFields(restored.fields);
        setDraftSubtasks(restored.subtasks);
        setSelectedPredecessorIds(restoredLinks.predecessorIds);
        setSelectedSuccessorIds(restoredLinks.successorIds);
        setDirty(false);
        setFeedback({ kind: "ok", text: "已回滚并恢复为待审幽灵提案。" });
      } else {
        router.push(`/projects/${projectId}`);
        router.refresh();
      }
    } catch {
      setFeedback({ kind: "error", text: "网络异常，请稍后再试" });
    } finally {
      setDeciding(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* 顶部：幽灵提案审阅控制条 */}
      <div className="ac-card flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5 text-xs">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-primary-soft px-2.5 py-1 font-semibold text-primary">
            <ProposalSourceIcon source={proposal.source} className="h-3.5 w-3.5" />
            <span>幽灵提案 · {sourceText}</span>
          </span>
          <button
            type="button"
            onClick={() => setShieldOpen(true)}
            className={`ghost-tag ghost-shield-pill cursor-pointer rounded-full px-3 py-1 ${
              shield.severity === "fail"
                ? "ghost-tag--fail"
                : shield.severity === "warn"
                  ? "ghost-tag--warn"
                  : "ghost-tag--pass"
            }`}
            title="点击查看 6 维确定性护栏体检详情"
          >
            <IconShield className="ghost-shield-pill-icon h-3.5 w-3.5 shrink-0" />
            <span>{proposal.guardrailReport.scoreText}</span>
          </button>
          {(proposal.hasManualEdits || dirty) && (
            <span className="text-ink-faint">
              {dirty ? "有未保存修改" : "已人工微调"}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {editable && (proposal.hasManualEdits || dirty) && (
            <button
              type="button"
              disabled={saving || deciding}
              onClick={() => void resetToAiDefault()}
              className="ac-btn-ghost px-3 py-1.5 text-xs"
            >
              恢复 AI 默认方案
            </button>
          )}
          {editable && dirty && (
            <button
              type="button"
              disabled={saving || deciding}
              onClick={() => void saveDraft()}
              className="ac-btn-ghost px-3 py-1.5 text-xs"
            >
              {saving ? "复检中…" : "保存并重检 6 维护栏"}
            </button>
          )}
          {editable && (
            <>
              <button
                type="button"
                disabled={saving || deciding}
                onClick={() => void handleDecide("reject")}
                className="ac-btn-ghost px-3 py-1.5 text-xs hover:text-high"
              >
                忽略
              </button>
              <button
                type="button"
                disabled={
                  saving || deciding || (!dirty && !proposal.guardrailReport.passed)
                }
                onClick={() => void handleDecide("commit")}
                className="ac-btn px-4 py-1.5 text-xs"
              >
                {deciding ? "落库中…" : "采纳落库"}
              </button>
            </>
          )}
          {proposal.status === "committed" && canWrite && (
            <button
              type="button"
              disabled={deciding}
              onClick={() => void handleDecide("rollback")}
              className="ac-btn-ghost px-3.5 py-1.5 text-xs"
            >
              {deciding ? "回滚中…" : "一键回滚"}
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-2xl px-4 py-2.5 text-xs font-medium ${
            feedback.kind === "error"
              ? "bg-high-soft text-high"
              : "bg-primary-soft text-primary"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* 标题与元信息（对齐普通任务详情页 header） */}
      <header className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-display text-2xl font-semibold text-ink">
            {showTaskForm ? fields.title || proposal.title : proposal.title}
          </h1>
          {showTaskForm && (
            <>
              <span className={`ac-badge ${STATUS_BADGE[fields.status] ?? ""}`}>
                {STATUS_TEXT[fields.status] ?? fields.status}
              </span>
              <span className={`ac-badge ${PRIORITY_BADGE[fields.priority] ?? ""}`}>
                {PRIORITY_TEXT[fields.priority] ?? fields.priority}
              </span>
            </>
          )}
          <span className="ac-badge bg-primary-soft text-primary">
            {proposal.status === "pending"
              ? "待审幽灵态"
              : proposal.status === "committed"
                ? "已落库"
                : "已处理"}
          </span>
        </div>
        <p className="text-xs text-ink-faint">
          {fields.assigneeId ? (memberNameById.get(fields.assigneeId) ?? "未分配") : "未分配"}
          {(fields.startDate || fields.dueDate) &&
            ` · ${fields.startDate || "…"}→${fields.dueDate || "…"}`}
          {` · 提案生成于 ${formatDateTime(timeZone, new Date(proposal.createdAt))}`}
          {baseTask && (
            <>
              {" · 关联原任务："}
              <Link
                href={`/projects/${projectId}/tasks/${baseTask.id}`}
                className="text-primary underline"
              >
                {baseTask.title}
              </Link>
            </>
          )}
        </p>
      </header>

      {/* 卡片 1：任务属性与描述编辑（1:1 对齐普通任务详情页 TaskOverview） */}
      <section className="ac-card space-y-5 p-6">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink">任务详情与描述</h2>
          <span className="text-xs text-ink-faint">
            {editable ? "修改后将重新通过 6 维护栏校验" : "当前不可编辑"}
          </span>
        </div>

        {showTaskForm && (
          <div className="space-y-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-ink-soft">任务标题</span>
              <input
                type="text"
                value={fields.title}
                disabled={!editable}
                onChange={(e) => updateField("title", e.target.value)}
                className="ac-field w-full"
                placeholder="输入任务标题"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-ink-soft">描述</span>
              <textarea
                rows={4}
                value={fields.description}
                disabled={!editable}
                onChange={(e) => updateField("description", e.target.value)}
                className="ac-field w-full resize-y"
                placeholder="补充任务目标、交付物或验收标准…"
              />
            </label>

            <div className="grid gap-4 sm:grid-cols-3">
              <label className="space-y-1.5">
                <span className="text-xs font-medium text-ink-soft">状态</span>
                <select
                  value={fields.status}
                  disabled={!editable}
                  onChange={(e) =>
                    updateField("status", e.target.value as DraftTaskFields["status"])
                  }
                  className="ac-field w-full"
                >
                  <option value="todo">待办</option>
                  <option value="doing">进行中</option>
                  <option value="done">已完成</option>
                </select>
              </label>

              <label className="space-y-1.5">
                <span className="text-xs font-medium text-ink-soft">优先级</span>
                <select
                  value={fields.priority}
                  disabled={!editable}
                  onChange={(e) =>
                    updateField("priority", e.target.value as DraftTaskFields["priority"])
                  }
                  className="ac-field w-full"
                >
                  <option value="low">低</option>
                  <option value="medium">中</option>
                  <option value="high">高</option>
                </select>
              </label>

              <label className="space-y-1.5">
                <span className="text-xs font-medium text-ink-soft">负责人</span>
                <select
                  value={fields.assigneeId}
                  disabled={!editable}
                  onChange={(e) => updateField("assigneeId", e.target.value)}
                  className="ac-field w-full"
                >
                  <option value="">未分配</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1.5">
                <span className="text-xs font-medium text-ink-soft">里程碑</span>
                <select
                  value={fields.milestoneId}
                  disabled={!editable}
                  onChange={(e) => updateField("milestoneId", e.target.value)}
                  className="ac-field w-full"
                >
                  <option value="">无里程碑</option>
                  {milestones.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1.5">
                <span className="text-xs font-medium text-ink-soft">起始日</span>
                <input
                  type="date"
                  value={fields.startDate}
                  disabled={!editable}
                  onChange={(e) => updateField("startDate", e.target.value)}
                  className="ac-field w-full"
                />
              </label>

              <label className="space-y-1.5">
                <span className="text-xs font-medium text-ink-soft">截止日</span>
                <input
                  type="date"
                  value={fields.dueDate}
                  disabled={!editable}
                  onChange={(e) => updateField("dueDate", e.target.value)}
                  className="ac-field w-full"
                />
              </label>
            </div>

            {/* 前置任务 & 后置任务（与普通任务详情页同款，修改后实时走 6 维护栏 DAG 成环校验） */}
            <div className="space-y-3 border-t border-line pt-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-ink-soft">
                    前置任务（仅同级，可多选）
                  </span>
                  <span className="text-[11px] text-ink-faint">
                    当前任务开始前需先完成的同级任务
                  </span>
                </div>
                {siblingTasks.length === 0 ? (
                  <p className="text-xs text-ink-faint">暂无可选的同级任务</p>
                ) : (
                  <div className="flex flex-wrap gap-x-3.5 gap-y-2">
                    {siblingTasks.map((t) => (
                      <label
                        key={`pred-${t.id}`}
                        className="flex cursor-pointer items-center gap-1.5 text-sm text-ink"
                      >
                        <input
                          type="checkbox"
                          disabled={!editable}
                          checked={selectedPredecessorIds.includes(t.id)}
                          onChange={() => togglePredecessor(t.id)}
                          className="h-4 w-4 accent-primary"
                        />
                        <span>{t.title}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-ink-soft">
                    后置任务（仅同级，可多选）
                  </span>
                  <span className="text-[11px] text-ink-faint">
                    依赖当前任务完成后推进的同级任务（成环将被 6 维护栏拦截）
                  </span>
                </div>
                {siblingTasks.length === 0 ? (
                  <p className="text-xs text-ink-faint">暂无可选的同级任务</p>
                ) : (
                  <div className="flex flex-wrap gap-x-3.5 gap-y-2">
                    {siblingTasks.map((t) => (
                      <label
                        key={`succ-${t.id}`}
                        className="flex cursor-pointer items-center gap-1.5 text-sm text-ink"
                      >
                        <input
                          type="checkbox"
                          disabled={!editable}
                          checked={selectedSuccessorIds.includes(t.id)}
                          onChange={() => toggleSuccessor(t.id)}
                          className="h-4 w-4 accent-primary"
                        />
                        <span>{t.title}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {proposal.reasoning && (
          <div className="rounded-2xl bg-sunken px-4 py-3 text-xs leading-relaxed text-ink-soft">
            <span className="font-semibold text-ink">AI 提案说明：</span>
            {proposal.reasoning}
          </div>
        )}
      </section>

      {/* 卡片 2：子任务（仅任务类提案渲染；支持编辑待审子任务 + 展示原任务已有子任务） */}
      {showTaskForm && (
        <section className="ac-card space-y-4 p-6">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-base font-semibold text-ink">
            子任务{" "}
            <span className="text-xs font-normal text-ink-faint">
              （已有 {existingSubtasks.length} · 本次待新增 {draftSubtasks.length}）
            </span>
          </h2>
        </div>

        {existingSubtasks.length === 0 && draftSubtasks.length === 0 ? (
          <p className="text-xs text-ink-faint">暂无子任务，可在下方添加待落库子任务。</p>
        ) : (
          <ul className="space-y-2">
            {existingSubtasks.map((s) => (
              <li
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-sunken px-3.5 py-2.5 text-sm"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="ac-badge bg-low-soft text-low">已有</span>
                  <span className="truncate font-medium text-ink">{s.title}</span>
                </div>
                <span className="text-xs text-ink-faint">
                  {s.assigneeName ?? "未分配"}
                  {s.dueDate ? ` · ${s.dueDate}` : ""}
                </span>
              </li>
            ))}
            {draftSubtasks.map((s) => (
              <li
                key={s.key}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-primary-soft/60 px-3.5 py-2.5 text-sm"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="ac-badge bg-primary-soft text-primary">待落库</span>
                  <span className="truncate font-medium text-ink">{s.title}</span>
                  <span className={`ac-badge ${PRIORITY_BADGE[s.priority] ?? ""}`}>
                    {PRIORITY_TEXT[s.priority]}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs text-ink-soft">
                  <span>
                    {s.assigneeId ? (memberNameById.get(s.assigneeId) ?? "未分配") : "未分配"}
                    {s.dueDate ? ` · ${s.dueDate}` : ""}
                  </span>
                  {editable && (
                    <button
                      type="button"
                      onClick={() => removeDraftSubtask(s.key)}
                      className="text-ink-faint hover:text-high"
                    >
                      移除
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {editable && (
          <div className="grid gap-2.5 pt-1 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto_auto]">
            <input
              type="text"
              value={newSubTitle}
              onChange={(e) => setNewSubTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addDraftSubtask();
                }
              }}
              placeholder="新增待落库子任务标题"
              className="ac-field"
            />
            <select
              value={newSubAssignee}
              onChange={(e) => setNewSubAssignee(e.target.value)}
              className="ac-field"
              aria-label="子任务负责人"
            >
              <option value="">未分配</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            <select
              value={newSubPriority}
              onChange={(e) =>
                setNewSubPriority(e.target.value as "low" | "medium" | "high")
              }
              className="ac-field"
              aria-label="子任务优先级"
            >
              <option value="low">低</option>
              <option value="medium">中</option>
              <option value="high">高</option>
            </select>
            <input
              type="date"
              value={newSubDue}
              onChange={(e) => setNewSubDue(e.target.value)}
              className="ac-field"
              aria-label="子任务截止日"
            />
            <button
              type="button"
              onClick={addDraftSubtask}
              disabled={!newSubTitle.trim()}
              className="ac-btn whitespace-nowrap px-4 py-2 text-xs"
            >
              添加子任务
            </button>
          </div>
        )}
      </section>
      )}

      {/* 补充卡片：本提案包含的其他变更（如多任务其余条目、释放资源、沉淀 Skill、调整依赖） */}
      {otherOperations.length > 0 && (
        <section className="ac-card space-y-3 p-6">
          <h2 className="font-display text-base font-semibold text-ink">
            {showTaskForm ? "本提案包含的其他变更" : "提案变更内容"}{" "}
            <span className="text-xs font-normal text-ink-faint">
              ({otherOperations.length})
            </span>
          </h2>
          <ul className="space-y-2.5">
            {otherOperations.map((op, idx) => (
              <li key={`${op.kind}-${idx}`} className="rounded-2xl bg-sunken px-4 py-3 text-xs">
                {op.kind === "create_task" && (
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="ac-badge bg-primary-soft text-primary">新建任务</span>
                      <span className="font-semibold text-ink">{op.title}</span>
                    </div>
                    {op.description && <p className="text-ink-soft">{op.description}</p>}
                  </div>
                )}
                {op.kind === "update_task" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="ac-badge bg-primary-soft text-primary">更新任务</span>
                    <span className="font-semibold text-ink">{op.taskTitle}</span>
                  </div>
                )}
                {op.kind === "end_resource" && (
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="ac-badge bg-primary-soft text-primary">释放资源占用</span>
                      <span className="font-semibold text-ink">{op.resourceName}</span>
                    </div>
                    <p className="text-ink-soft">结束当前资源占用记录，释放给团队队列。</p>
                  </div>
                )}
                {op.kind === "create_skill_draft" && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="ac-badge bg-primary-soft text-primary">沉淀 Skill</span>
                      <span className="font-semibold text-ink">{op.name}</span>
                    </div>
                    <p className="text-ink-soft">{op.description}</p>
                    <pre className="whitespace-pre-wrap rounded-xl bg-surface/60 p-3 font-sans text-xs leading-relaxed text-ink">
                      {op.instructions}
                    </pre>
                  </div>
                )}
                {op.kind === "edit_links" && (
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="ac-badge bg-primary-soft text-primary">调整依赖</span>
                      <span className="font-semibold text-ink">
                        {op.predecessorTitle ?? op.predecessorId}
                      </span>
                    </div>
                    <p className="text-ink-soft">
                      新增依赖 {op.add.length} 条，移除 {op.remove.length} 条
                    </p>
                  </div>
                )}
                {op.kind === "upload_attachment" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="ac-badge bg-low-soft text-low">归档附件</span>
                    <span className="font-semibold text-ink">{op.filename}</span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* 卡片 3：原任务附件（只读参考，仅关联原任务时展示） */}
      {baseTask && (
        <section className="ac-card space-y-3 p-6">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-ink">
              附件{" "}
              <span className="text-xs font-normal text-ink-faint">
                ({existingAttachments.length})
              </span>
            </h2>
            <span className="text-xs text-ink-faint">原任务上下文（只读参考）</span>
          </div>
          {existingAttachments.length === 0 ? (
            <p className="text-xs text-ink-faint">原任务暂无附件。</p>
          ) : (
            <ul className="space-y-2">
              {existingAttachments.map((a) => (
                <li
                  key={a.id}
                  className="flex items-center justify-between gap-3 rounded-2xl bg-sunken px-3.5 py-2.5 text-sm"
                >
                  <div className="min-w-0">
                    <span className="block truncate font-medium text-ink">{a.filename}</span>
                    <span className="text-xs text-ink-faint">
                      {fmtSize(a.size)} · {a.uploaderName} ·{" "}
                      {formatDateTime(timeZone, new Date(a.createdAt))}
                    </span>
                  </div>
                  <a
                    href={`/api/attachments/${a.id}`}
                    download={a.filename}
                    className="shrink-0 text-xs text-primary underline"
                  >
                    下载
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* 卡片 4：原任务留言板（只读参考，避免未落库草案污染真实任务讨论） */}
      {baseTask && (
        <section className="ac-card space-y-3 p-6">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-ink">
              留言板{" "}
              <span className="text-xs font-normal text-ink-faint">
                ({existingComments.length})
              </span>
            </h2>
            <span className="text-xs text-ink-faint">
              原任务历史讨论（只读参考，拍板后可继续留言）
            </span>
          </div>
          {existingComments.length === 0 ? (
            <p className="text-xs text-ink-faint">原任务暂无留言。</p>
          ) : (
            <ul className="space-y-2.5">
              {existingComments.map((c) => (
                <li key={c.id} className="rounded-2xl bg-sunken px-4 py-3 text-sm">
                  <div className="flex items-center justify-between gap-2 text-xs text-ink-faint">
                    <span className="font-medium text-ink">{c.authorName}</span>
                    <span>{formatDateTime(timeZone, new Date(c.createdAt))}</span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-ink-soft">
                    {c.content}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {shieldOpen && (
        <GuardrailShieldModal
          proposal={proposal}
          busy={deciding || saving}
          onClose={() => setShieldOpen(false)}
          onCommit={editable ? () => void handleDecide("commit") : undefined}
          onReject={editable ? () => void handleDecide("reject") : undefined}
        />
      )}
    </div>
  );
}
