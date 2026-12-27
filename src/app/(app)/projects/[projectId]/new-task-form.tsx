"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createTaskAction, type FormState } from "./actions";

export function NewTaskForm({
  projectId,
  members,
  milestones,
  topLevelTasks = [],
  projectStart,
  projectEnd,
}: {
  projectId: string;
  members: { id: string; name: string }[];
  milestones: { id: string; title: string }[];
  topLevelTasks?: { id: string; title: string }[];
  projectStart?: string | null;
  projectEnd?: string | null;
}) {
  // 任务日期须落在项目周期内：原生 min/max 先行拦截，服务端 createTask 仍兜底
  const dateBounds = {
    min: projectStart ?? undefined,
    max: projectEnd ?? undefined,
  };
  const [state, formAction, pending] = useActionState<FormState, FormData>(
    createTaskAction,
    null,
  );

  const [predecessorIds, setPredecessorIds] = useState<string[]>([]);
  const [successorIds, setSuccessorIds] = useState<string[]>([]);
  const [openMenu, setOpenMenu] = useState<"pred" | "succ" | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; openUp: boolean } | null>(
    null,
  );
  const predBtnRef = useRef<HTMLButtonElement>(null);
  const succBtnRef = useRef<HTMLButtonElement>(null);
  const portalMenuRef = useRef<HTMLDivElement>(null);
  const wasPendingRef = useRef(false);

  // 创建成功后清空已选前置/后置依赖
  useEffect(() => {
    if (wasPendingRef.current && !pending && !state?.error) {
      const timer = window.setTimeout(() => {
        setPredecessorIds([]);
        setSuccessorIds([]);
        setOpenMenu(null);
      }, 0);
      wasPendingRef.current = false;
      return () => window.clearTimeout(timer);
    }
    wasPendingRef.current = pending;
  }, [pending, state]);

  function openOrToggleMenu(kind: "pred" | "succ") {
    if (openMenu === kind) {
      setOpenMenu(null);
      return;
    }
    const btn = kind === "pred" ? predBtnRef.current : succBtnRef.current;
    if (btn) {
      const rect = btn.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = spaceBelow < 250 && rect.top > spaceBelow;
      const left = Math.min(rect.left, Math.max(12, window.innerWidth - 268));
      setMenuPos({
        top: openUp ? rect.top - 6 : rect.bottom + 6,
        left,
        openUp,
      });
    }
    setOpenMenu(kind);
  }

  // 点击外部、按 Esc 或窗口滚动/缩放时关闭弹层（Portal 到 body，彻底避免被下方卡片遮挡）
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        portalMenuRef.current?.contains(target) ||
        predBtnRef.current?.contains(target) ||
        succBtnRef.current?.contains(target)
      ) {
        return;
      }
      setOpenMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    const onScrollOrResize = (e: Event) => {
      if (portalMenuRef.current && e.target instanceof Node && portalMenuRef.current.contains(e.target)) {
        return;
      }
      setOpenMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [openMenu]);

  function togglePred(id: string) {
    setPredecessorIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  function toggleSucc(id: string) {
    setSuccessorIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  const activeIsPred = openMenu === "pred";
  const selectedIds = activeIsPred ? predecessorIds : successorIds;
  const oppositeIds = activeIsPred ? successorIds : predecessorIds;

  return (
    <form action={formAction} className="ac-card flex flex-col gap-2.5 p-4" data-tutorial="new-task-form">
      <h2 className="font-medium text-ink">新建任务</h2>
      <input type="hidden" name="projectId" value={projectId} />
      {predecessorIds.map((id) => (
        <input key={`pred-${id}`} type="hidden" name="predecessorIds" value={id} />
      ))}
      {successorIds.map((id) => (
        <input key={`succ-${id}`} type="hidden" name="successorIds" value={id} />
      ))}

      <input name="title" placeholder="任务标题" className="ac-field" />
      <textarea
        name="description"
        placeholder="任务描述（可选）"
        rows={3}
        className="ac-field min-h-[5.5rem] flex-1 resize-none"
      />

      {/* 第 1 栏：负责人 + 里程碑 + 优先级 + 起止日期同一行 */}
      <div className="flex flex-wrap items-center gap-2">
        <select name="assigneeId" defaultValue="" className="ac-field w-auto text-sm">
          <option value="">未分配</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <select name="milestoneId" defaultValue="" className="ac-field w-auto text-sm">
          <option value="">无里程碑</option>
          {milestones.map((m) => (
            <option key={m.id} value={m.id}>
              {m.title}
            </option>
          ))}
        </select>
        <select name="priority" defaultValue="medium" className="ac-field w-auto text-sm">
          <option value="low">低</option>
          <option value="medium">中</option>
          <option value="high">高</option>
        </select>
        <label className="flex items-center gap-1 text-sm text-ink-faint">
          起
          <input type="date" name="startDate" {...dateBounds} className="ac-field w-auto text-sm" />
        </label>
        <label className="flex items-center gap-1 text-sm text-ink-faint">
          止
          <input type="date" name="dueDate" {...dateBounds} className="ac-field w-auto text-sm" />
        </label>
      </div>

      {/* 第 2 栏：前置任务 / 后置任务多选弹出胶囊 + 审批开关 + 创建按钮 */}
      <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
        <button
          ref={predBtnRef}
          type="button"
          onClick={() => openOrToggleMenu("pred")}
          aria-expanded={openMenu === "pred"}
          className={`ac-btn-ghost inline-flex items-center gap-1.5 px-3 py-1.5 text-xs ${
            predecessorIds.length > 0 ? "border-primary/40 bg-primary-soft text-primary" : ""
          }`}
        >
          <span>
            前置任务{predecessorIds.length > 0 ? ` · ${predecessorIds.length}` : ""}
          </span>
          <span aria-hidden className="text-[10px] opacity-70">
            ▾
          </span>
        </button>

        <button
          ref={succBtnRef}
          type="button"
          onClick={() => openOrToggleMenu("succ")}
          aria-expanded={openMenu === "succ"}
          className={`ac-btn-ghost inline-flex items-center gap-1.5 px-3 py-1.5 text-xs ${
            successorIds.length > 0 ? "border-primary/40 bg-primary-soft text-primary" : ""
          }`}
        >
          <span>
            后置任务{successorIds.length > 0 ? ` · ${successorIds.length}` : ""}
          </span>
          <span aria-hidden className="text-[10px] opacity-70">
            ▾
          </span>
        </button>

        {/* 默认勾选：沿用审批流上线后的口径；关掉后学生拖到「已完成」即直接完成 */}
        <label
          className="flex items-center gap-1.5 text-sm text-ink-faint"
          title="不勾选时，学生把任务拖到「已完成」即直接完成，不会生成审批申请"
        >
          <input
            type="checkbox"
            name="requireApproval"
            defaultChecked
            className="accent-primary"
          />
          完成后需要审批
        </label>

        <button disabled={pending} className="ac-btn ml-auto px-4 py-2 text-sm">
          {pending ? "创建中…" : "创建任务"}
        </button>
      </div>

      {state?.error && <p className="text-sm text-high">{state.error}</p>}

      {openMenu &&
        menuPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={portalMenuRef}
            role="menu"
            style={{
              position: "fixed",
              left: `${menuPos.left}px`,
              top: `${menuPos.top}px`,
              transform: menuPos.openUp ? "translateY(-100%)" : undefined,
            }}
            className="ac-pop-in z-[70] flex w-64 flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-pop"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-line/60 px-3.5 py-2.5">
              <span className="text-xs font-medium text-ink-soft">
                {activeIsPred ? "选择前置任务（同级）" : "选择后置任务（同级）"}
              </span>
              {selectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => (activeIsPred ? setPredecessorIds([]) : setSuccessorIds([]))}
                  className="text-[11px] text-ink-faint hover:text-primary"
                >
                  清空
                </button>
              )}
            </div>
            <div className="ac-thin-scroll max-h-52 overflow-y-auto p-2">
              {topLevelTasks.length === 0 ? (
                <p className="px-1.5 py-2 text-xs text-ink-faint">暂无可选的已有顶层任务</p>
              ) : (
                <div className="space-y-0.5">
                  {topLevelTasks.map((t) => {
                    const checked = selectedIds.includes(t.id);
                    const blocked = oppositeIds.includes(t.id);
                    return (
                      <label
                        key={t.id}
                        className={`flex items-center gap-2 rounded-xl px-2 py-1.5 text-xs ${
                          blocked
                            ? "cursor-not-allowed opacity-45"
                            : "cursor-pointer hover:bg-sunken"
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={blocked}
                          checked={checked}
                          onChange={() => (activeIsPred ? togglePred(t.id) : toggleSucc(t.id))}
                          className="h-3.5 w-3.5 shrink-0 accent-primary"
                        />
                        <span className="min-w-0 flex-1 truncate text-ink">{t.title}</span>
                        {blocked && (
                          <span className="shrink-0 text-[10px] text-ink-faint">
                            {activeIsPred ? "已选后置" : "已选前置"}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </form>
  );
}
