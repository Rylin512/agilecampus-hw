"use client";

import { useCallback, useEffect, useMemo, useOptimistic, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { deriveColumns, type BoardColumn, type ColumnPatch } from "@/lib/board-columns";
import type { GroupBy } from "@/lib/board-filters";
import type { TaskPriority } from "@/lib/task-constants";
import type { ProposalView } from "@/lib/proposals/types";
import { moveTaskAction, toggleProjectTaskPinAction } from "./actions";
import { TaskCard } from "./task-card";
import { sortPinnedTasks } from "@/lib/workbench-order";
import { ACTIVITY_NEW_EVENT } from "@/components/activity-feed";
import { CompletionRequestModal } from "@/components/completion-request-modal";
import { columnKeyAt } from "@/lib/board-hit-test";
import "@/components/proposals/ghost-ui.css";
import { useProjectProposals } from "@/components/proposals/use-project-proposals";
import {
  GhostTaskCard,
  getProposalTargetStatusColumn,
} from "@/components/proposals/ghost-task-card";
import { IconUndo, IconX } from "@/components/proposals/ghost-icons";
import { GuardrailShieldModal } from "@/components/proposals/guardrail-shield-modal";

export type Option = { id: string; name: string };

export type BoardTask = {
  id: string;
  title: string;
  description: string | null;
  completionNote: string | null;
  status: "todo" | "doing" | "done";
  priority: TaskPriority;
  startDate: string | null;
  dueDate: string | null;
  assigneeName: string | null;
  assigneeId: string | null;
  milestoneId: string | null;
  labels: { id: string; name: string; color: string }[];
  /** 完成是否需要审批：false 时学生拖到「已完成」直接完成，不弹完成申请 */
  requireApproval: boolean;
  /** 项目页团队置顶时刻（ISO 字符串；所有人可见，与工作台个人置顶完全独立） */
  pinnedAt?: string | null;
  /** 有未决完成申请：卡片归入「待审批」列（状态仍是 todo/doing） */
  pendingApproval?: { requestId: string; canDecide: boolean };
  /** 直接子任务的进度；无子任务时缺省 */
  subTotal?: number;
  subDone?: number;
};

function Column({
  column,
  tasks,
  ghostProposals,
  affectedTaskIds,
  busyProposalIds,
  collapsingProposalIds,
  projectId,
  canWrite,
  canPin,
  stretch,
  highlight,
  onTogglePin,
  onInspectProposal,
  onCommitProposal,
  onRejectProposal,
  onHoverProposal,
}: {
  column: BoardColumn;
  tasks: BoardTask[];
  ghostProposals: ProposalView[];
  affectedTaskIds: Set<string>;
  busyProposalIds: Set<string>;
  collapsingProposalIds: Set<string>;
  projectId: string;
  canWrite: boolean;
  canPin: boolean;
  /** 状态分组四列在宽屏均分整行；其他分组保持固定宽度横向滚动 */
  stretch?: boolean;
  /** 指针命中兜底：dnd-kit 的 over 在缩放/浮层下可能为空 */
  highlight?: boolean;
  onTogglePin: (task: BoardTask) => void;
  onInspectProposal: (proposal: ProposalView) => void;
  onCommitProposal: (proposalId: string) => void;
  onRejectProposal: (proposalId: string) => void;
  onHoverProposal: (taskIds: string[]) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: column.key });
  // 列内排序：已置顶的真实任务卡片始终最前（按 pinnedAt 倒序），其余保持原有顺序；幽灵卡不参与置顶
  const orderedTasks = sortPinnedTasks(tasks);

  return (
    <div
      ref={setNodeRef}
      data-board-column={column.key}
      className={`proj-column proj-board-column min-h-40 shrink-0 space-y-2 p-3 transition-colors max-sm:snap-start ${
        stretch ? "w-72 lg:w-auto lg:min-w-[13rem] lg:flex-1" : "w-72"
      } ${isOver || highlight ? "drop" : ""}`}
    >
      <h3 className={`flex items-center gap-2 text-sm font-semibold ${column.tone}`}>
        {column.label}
        <span className="ac-badge bg-surface text-ink-soft">{tasks.length}</span>
        {ghostProposals.length > 0 && (
          <span className="ml-auto text-[11px] font-normal text-ink-faint">
            +{ghostProposals.length} 幽灵
          </span>
        )}
      </h3>
      {ghostProposals.map((p) => (
        <GhostTaskCard
          key={p.id}
          proposal={p}
          busy={busyProposalIds.has(p.id)}
          collapsing={collapsingProposalIds.has(p.id)}
          onInspect={onInspectProposal}
          onCommit={onCommitProposal}
          onReject={onRejectProposal}
          onHoverChange={onHoverProposal}
        />
      ))}
      {orderedTasks.map((t) => {
        const isAffected = affectedTaskIds.has(t.id);
        return (
          <div key={t.id} className={isAffected ? "ghost-affected-highlight" : undefined}>
            <TaskCard
              task={t}
              projectId={projectId}
              canWrite={canWrite}
              canPin={canPin}
              onTogglePin={canPin ? () => onTogglePin(t) : undefined}
            />
          </div>
        );
      })}
    </div>
  );
}

export function Board({
  projectId,
  tasks,
  groupBy,
  canWrite,
  canPin = false,
  viewerRole,
  members,
  milestones,
}: {
  projectId: string;
  tasks: BoardTask[];
  groupBy: GroupBy;
  canWrite: boolean;
  /** 当前用户是否拥有「项目看板置顶」权限（团队管理员或被勾选） */
  canPin?: boolean;
  /** 看板访问者在团队里的角色：学生拖到「已完成」要走完成申请弹窗 */
  viewerRole: "admin" | "teacher" | "student";
  members: Option[];
  milestones: Option[];
}) {
  const [, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const [optimisticTasks, updateOptimistic] = useOptimistic(
    tasks,
    (
      current,
      action:
        | { type: "move"; taskId: string; patch: ColumnPatch; clearPending?: boolean }
        | { type: "pin"; taskId: string; pinnedAt: string | null },
    ) => {
      if (action.type === "pin") {
        return current.map((t) =>
          t.id === action.taskId ? { ...t, pinnedAt: action.pinnedAt } : t,
        );
      }
      return current.map((t) =>
        t.id === action.taskId
          ? {
              ...t,
              ...action.patch,
              // 待审批卡片拖回待办/进行中 = 撤回申请：同步摘掉派生字段，卡片立即回列
              ...(action.clearPending ? { pendingApproval: undefined } : {}),
            }
          : t,
      );
    },
  );

  function handleTogglePin(task: BoardTask) {
    if (!canPin) return;
    const nextPinnedAt = task.pinnedAt ? null : new Date().toISOString();
    startTransition(async () => {
      setError(null);
      updateOptimistic({ type: "pin", taskId: task.id, pinnedAt: nextPinnedAt });
      const res = await toggleProjectTaskPinAction({ taskId: task.id, projectId });
      if ("error" in res) {
        setError(res.error);
        return;
      }
      router.refresh();
    });
  }
  const [activeTask, setActiveTask] = useState<BoardTask | null>(null);
  // 浮层宽度取被拖卡片的实际宽度：状态分组下四列均分，卡片不再是固定 288px
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  // 与工作台看板同一套指针命中：dnd-kit 的 over 在嵌套/缩放下可能为空
  const [overKey, setOverKey] = useState<string | null>(null);
  const dragPointRef = useRef<{ x: number; y: number } | null>(null);
  // 学生拖到「已完成」→ 完成申请弹窗（确认 + 完成情况/附件），任务留在原列
  const [completionTask, setCompletionTask] = useState<BoardTask | null>(null);
  // 幽灵提案层状态（盘古守望 Bot / MCP / 群聊听诊）
  const {
    pendingProposals,
    connected: proposalsConnected,
    isDemo: proposalsDemo,
    busyIds: busyProposalIds,
    rollbackState,
    decide: decideProposal,
    dismissRollback,
  } = useProjectProposals(projectId);
  const [inspectingProposal, setInspectingProposal] = useState<ProposalView | null>(null);
  const [proposalError, setProposalError] = useState<string | null>(null);
  const [collapsingProposalIds, setCollapsingProposalIds] = useState<Set<string>>(() => new Set());
  const [hoveredTaskIds, setHoveredTaskIds] = useState<string[]>([]);
  const affectedTaskIds = useMemo(() => new Set(hoveredTaskIds), [hoveredTaskIds]);

  const handleProposalDecide = useCallback(
    async (proposalId: string, action: "commit" | "reject" | "rollback") => {
      setProposalError(null);
      if (action === "commit" || action === "reject") {
        setCollapsingProposalIds((prev) => {
          const next = new Set(prev);
          next.add(proposalId);
          return next;
        });
      }
      const res = await decideProposal(proposalId, action, "board_ghost");
      if (!res.ok) {
        setCollapsingProposalIds((prev) => {
          const next = new Set(prev);
          next.delete(proposalId);
          return next;
        });
        setProposalError(res.error ?? "操作失败");
        return;
      }
      setInspectingProposal((curr) => (curr?.id === proposalId ? null : curr));
      if (action === "commit" || action === "reject") {
        window.setTimeout(() => {
          setCollapsingProposalIds((prev) => {
            const next = new Set(prev);
            next.delete(proposalId);
            return next;
          });
        }, 320);
      }
    },
    [decideProposal],
  );
  // 桌面：按下移动 4px 即拖（与之前完全一致）。
  // 触屏：长按 250ms 才进入拖拽——手指一按就横滑仍然能滚看板列，不会误触发拖拽。
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
  );

  // 拖动中用指针位置驱动列高亮，结束时也用它兜底落列（浮层会盖住指针）
  useEffect(() => {
    if (!activeTask) return;
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      dragPointRef.current = { x: e.clientX, y: e.clientY };
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const p = dragPointRef.current;
        setOverKey(p ? columnKeyAt(p.x, p.y) : null);
      });
    };
    window.addEventListener("pointermove", onMove, true);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove, true);
      setOverKey(null);
    };
  }, [activeTask]);

  const columns = deriveColumns(groupBy, { members, milestones });

  const ghostsByColumn = useMemo(() => {
    const map = new Map<string, ProposalView[]>();
    const fallbackKey = columns[0]?.key ?? "todo";
    const colKeys = new Set(columns.map((c) => c.key));
    for (const p of pendingProposals) {
      let targetKey = fallbackKey;
      if (groupBy === "status") {
        const statusKey = getProposalTargetStatusColumn(p);
        targetKey = colKeys.has(statusKey) ? statusKey : fallbackKey;
      }
      const list = map.get(targetKey) ?? [];
      list.push(p);
      map.set(targetKey, list);
    }
    return map;
  }, [columns, groupBy, pendingProposals]);

  const showGhostBar =
    pendingProposals.length > 0 ||
    proposalsConnected ||
    proposalsDemo ||
    rollbackState !== null;

  function handleDragStart(event: DragStartEvent) {
    const taskId = String(event.active.id);
    const task = optimisticTasks.find((t) => t.id === taskId);
    setActiveTask(task ?? null);
    const node = document.querySelector<HTMLElement>(`[data-task-card-id="${taskId}"]`);
    setDragWidth(node?.offsetWidth || event.active.rect.current.initial?.width || null);
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveTask(null);
    setDragWidth(null);
    const taskId = String(event.active.id);
    const point = dragPointRef.current;
    dragPointRef.current = null;
    const over = event.over?.id ?? (point ? columnKeyAt(point.x, point.y) : null);
    if (!over) return;
    const column = columns.find((c) => c.key === String(over));
    const task = optimisticTasks.find((t) => t.id === taskId);
    // 已在目标列则无须提交
    if (!column || !task || column.matches(task)) return;

    // 审批中的卡片只允许拖回待办/进行中（= 撤回申请）；拖到待审批/已完成不作为
    if (task.pendingApproval && column.patch.status === "done") return;

    // 学生把任务拖到「待审批」或「已完成」：需要审批的才弹完成申请窗，
    // 关掉审批的直接落列完成（拖到「待审批」等同拖到「已完成」）。
    if (
      column.patch.status === "done" &&
      viewerRole === "student" &&
      task.status !== "done" &&
      task.requireApproval
    ) {
      setCompletionTask(task);
      return;
    }

    // 待审批卡拖回待办/进行中：服务端 updateTask 会撤掉未决申请，客户端同步清派生字段
    const clearPending =
      task.pendingApproval != null &&
      column.patch.status !== undefined &&
      column.patch.status !== "done";

    startTransition(async () => {
      setError(null);
      updateOptimistic({ type: "move", taskId, patch: column.patch, clearPending });
      const res = await moveTaskAction({ taskId, projectId, patch: column.patch });
      if (res?.error) {
        setError(res.error);
        return;
      }
      // 数据回流：新动态进最新记录列表、未读红点立即 +1，不等整页刷新
      window.dispatchEvent(
        new CustomEvent<string>(ACTIVITY_NEW_EVENT, { detail: `project:${projectId}` }),
      );
      router.refresh();
    });
  }

  return (
    <DndContext
      id={`board-${projectId}`}
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      {error && <p className="text-sm text-high">{error}</p>}
      {proposalError && <p className="mb-2 text-xs text-high">{proposalError}</p>}
      {showGhostBar && (
        <div className="ghost-status-bar glass-panel" role="status" aria-live="polite">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              aria-hidden
              className={`ghost-pulse-dot ${
                proposalsConnected || proposalsDemo ? "" : "ghost-pulse-dot--idle"
              }`}
            />
            <span className="font-medium text-ink">
              盘古守望 Bot {proposalsConnected || proposalsDemo ? "在线" : "待命"}
            </span>
            <span className="text-ink-faint">·</span>
            <span className="text-ink-soft">
              待审幽灵提案{" "}
              <strong className="font-semibold text-ink">{pendingProposals.length}</strong> 条
            </span>
            {proposalsDemo && (
              <span className="ghost-tag ghost-tag--neutral">演示数据</span>
            )}
          </div>
          {rollbackState && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="max-w-[16rem] truncate text-ink-soft">
                已落库：{rollbackState.title}
              </span>
              <button
                type="button"
                disabled={busyProposalIds.has(rollbackState.proposalId)}
                onClick={() => void handleProposalDecide(rollbackState.proposalId, "rollback")}
                className="ghost-btn ghost-btn--soft-primary px-2 py-0.5 text-[11px]"
              >
                <IconUndo className="h-3 w-3 shrink-0" />
                <span>一键回滚 ({rollbackState.remainingSec}s)</span>
              </button>
              <button
                type="button"
                onClick={dismissRollback}
                aria-label="关闭回滚提示"
                className="ghost-btn ghost-btn--ghost px-1.5 py-0.5 text-[11px]"
              >
                <IconX className="h-3 w-3 shrink-0" />
              </button>
            </div>
          )}
        </div>
      )}
      {/* 手机上给一句操作提示（桌面端不需要，隐藏） */}
      <p className="mb-2 text-xs text-ink-faint sm:hidden">
        左右滑动看各列，长按卡片可拖动
      </p>
      {/* 列数随分组维度而变，故横向滚动而非固定三栏；手机上逐列吸附，滑一列停一列。
          拖拽中临时关掉吸附，否则自动滚动每走一步都会被吸回列边。 */}
      <div
        className={`flex gap-6 overflow-x-auto pb-2 ${
          activeTask ? "max-sm:snap-none" : "max-sm:snap-x max-sm:snap-mandatory"
        }`}
      >
        {columns.map((col) => (
          <Column
            key={col.key}
            column={col}
            tasks={optimisticTasks.filter((t) => col.matches(t))}
            ghostProposals={ghostsByColumn.get(col.key) ?? []}
            affectedTaskIds={affectedTaskIds}
            busyProposalIds={busyProposalIds}
            collapsingProposalIds={collapsingProposalIds}
            projectId={projectId}
            canWrite={canWrite}
            canPin={canPin}
            stretch={groupBy === "status"}
            highlight={overKey === col.key}
            onTogglePin={handleTogglePin}
            onInspectProposal={setInspectingProposal}
            onCommitProposal={(id) => void handleProposalDecide(id, "commit")}
            onRejectProposal={(id) => void handleProposalDecide(id, "reject")}
            onHoverProposal={setHoveredTaskIds}
          />
        ))}
      </div>
      {inspectingProposal && (
        <GuardrailShieldModal
          proposal={inspectingProposal}
          busy={busyProposalIds.has(inspectingProposal.id)}
          onClose={() => setInspectingProposal(null)}
          onCommit={(id) => void handleProposalDecide(id, "commit")}
          onReject={(id) => void handleProposalDecide(id, "reject")}
        />
      )}
      {completionTask && (
        <CompletionRequestModal
          taskId={completionTask.id}
          projectId={projectId}
          taskTitle={completionTask.title}
          onClose={() => setCompletionTask(null)}
        />
      )}
      {/* 拖拽浮层：与工作台看板一致，portal 到 body，避免被任何祖先 transform 缩放；
          原位卡片留低透明幽灵（样式见 project.css 的 proj-ghost） */}
      {activeTask &&
        typeof document !== "undefined" &&
        createPortal(
          <DragOverlay dropAnimation={null}>
            <div
              className="ac-card proj-card proj-ghost w-72 p-3 text-sm"
              style={dragWidth ? { width: dragWidth } : undefined}
            >
              <p className="font-medium text-ink">{activeTask.title}</p>
              <p className="mt-1 text-xs text-ink-soft">
                {activeTask.assigneeName ?? "未分配"}
                {(activeTask.startDate || activeTask.dueDate) &&
                  ` · ${activeTask.startDate ?? "…"}→${activeTask.dueDate ?? "…"}`}
              </p>
            </div>
          </DragOverlay>,
          document.body,
        )}
    </DndContext>
  );
}
