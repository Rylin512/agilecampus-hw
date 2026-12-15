"use client";

import { useMemo, useState } from "react";
import { ContextMenu, type ContextMenuEntry } from "@/components/context-menu";
import { AssistantTagMessagesPanel } from "@/components/assistant-boards";
import { copyTextToClipboard } from "@/lib/clipboard";
import type { AssistantConversationSummary } from "@/lib/agent/assistant-panel-shared";
import {
  CONVERSATION_CATEGORY_MAX,
  CONVERSATION_CATEGORY_PRESETS,
  categoryLabel,
  compareConversationCategories,
  normalizeConversationCategory,
} from "@/lib/agent/conversation-category";

const CATEGORY_DATALIST_ID = "ac-conversation-category-presets";
const UNASSIGNED_PROJECT_KEY = "__unassigned_project__";

type HistoryViewMode = "project" | "category" | "tags";

/**
 * 行内分类编辑器：**自由输入**，预设只是快捷建议（datalist），不是白名单。
 * 回车 / 失焦提交；Escape 撤销；清空即「未分类」。
 */
function CategoryEditor({
  value,
  busy,
  onCommit,
}: {
  value: string | null;
  busy: boolean;
  onCommit: (category: string | null) => void;
}) {
  const [draft, setDraft] = useState(value ?? "");

  function commit() {
    const next = normalizeConversationCategory(draft);
    setDraft(next ?? "");
    if (next === value) return;
    onCommit(next);
  }

  return (
    <input
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === "Escape") {
          e.stopPropagation();
          setDraft(value ?? "");
          e.currentTarget.blur();
        }
      }}
      list={CATEGORY_DATALIST_ID}
      maxLength={CONVERSATION_CATEGORY_MAX}
      placeholder="未分类"
      aria-label="会话分类"
      title="输入自定义分类；留空为未分类"
      disabled={busy}
      className="w-[5.5rem] shrink-0 truncate rounded bg-transparent px-1 py-1 text-[11px] text-ink-faint outline-none transition-colors placeholder:text-ink-faint/60 hover:bg-surface focus:bg-surface disabled:cursor-default disabled:opacity-50"
    />
  );
}

/**
 * 历史对话浮层内容（3 视角）：
 * - 「按项目」（默认）：按持久化 `contextProjectId` 折叠分组 +「未指定项目」兜底组；
 * - 「按分类」：原 `conversations.category` 分组 + 右侧「自动归类」入口；
 * - 「消息标签」：收纳原 `AssistantBoards` 的 `message_tags` 检索与跳转定位。
 */
export function AssistantConversations({
  conversations,
  projects,
  activeId,
  busy,
  onSelect,
  onOpenMessage,
  onRename,
  onDelete,
  onCategorize,
  onAutoCategorize,
  onUnbindProject,
}: {
  conversations: AssistantConversationSummary[];
  projects: Array<{ id: string; name: string }>;
  activeId: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onOpenMessage: (conversationId: string, messageId: string) => void;
  /** 返回错误文案；null 表示成功 */
  onRename: (id: string, title: string) => Promise<string | null>;
  onDelete: (id: string) => void;
  /** 手动改分类；category=null 表示「未分类」。返回错误文案；null 表示成功 */
  onCategorize: (id: string, category: string | null) => Promise<string | null>;
  /** 自动归类所有未分类会话，返回错误文案；null 表示成功 */
  onAutoCategorize: () => Promise<string | null>;
  /** 将会话从项目移出，设为「未指定项目」 */
  onUnbindProject: (id: string) => Promise<string | null>;
}) {
  const [viewMode, setViewMode] = useState<HistoryViewMode>("project");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [categorizingId, setCategorizingId] = useState<string | null>(null);
  const [autoCategorizing, setAutoCategorizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    title: string;
    entries: ContextMenuEntry[];
  } | null>(null);

  const hasUncategorized = conversations.some((c) => !c.category);

  const projectNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.id, p.name);
    return map;
  }, [projects]);

  // 按项目分桶：已绑定项目按最近活动排在前，「未指定项目」固定兜底在最后
  const projectGroups = useMemo(() => {
    const map = new Map<
      string,
      { key: string; projectId: string | null; label: string; items: AssistantConversationSummary[] }
    >();
    for (const c of conversations) {
      const key = c.contextProjectId ?? UNASSIGNED_PROJECT_KEY;
      const existing = map.get(key);
      if (existing) {
        existing.items.push(c);
      } else {
        const label =
          c.contextProjectId === null
            ? "未指定项目"
            : (c.contextProjectName ?? projectNameMap.get(c.contextProjectId) ?? "已归档项目");
        map.set(key, {
          key,
          projectId: c.contextProjectId,
          label,
          items: [c],
        });
      }
    }
    const assigned: Array<{
      key: string;
      projectId: string | null;
      label: string;
      items: AssistantConversationSummary[];
    }> = [];
    let unassigned:
      | { key: string; projectId: string | null; label: string; items: AssistantConversationSummary[] }
      | undefined;
    for (const group of map.values()) {
      if (group.projectId === null) unassigned = group;
      else assigned.push(group);
    }
    return unassigned ? [...assigned, unassigned] : assigned;
  }, [conversations, projectNameMap]);

  // 按分类分桶：桶按预设/自定义/未分类排序，桶内保留传入的「最近用过」顺序
  const categoryGroups = useMemo(() => {
    const map = new Map<string | null, AssistantConversationSummary[]>();
    for (const c of conversations) {
      const key = c.category ?? null;
      const bucket = map.get(key);
      if (bucket) bucket.push(c);
      else map.set(key, [c]);
    }
    return [...map.entries()].sort(([a], [b]) => compareConversationCategories(a, b));
  }, [conversations]);

  const showCategoryHeaders =
    categoryGroups.length > 1 || categoryGroups[0]?.[0] != null;

  const categoryOptions = useMemo(() => {
    const names = new Set<string>(CONVERSATION_CATEGORY_PRESETS);
    for (const c of conversations) {
      if (c.category) names.add(c.category);
    }
    return [...names];
  }, [conversations]);

  function toggleGroup(key: string) {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  async function changeCategory(id: string, value: string) {
    if (categorizingId) return;
    setCategorizingId(id);
    setError(null);
    try {
      const message = await onCategorize(id, value || null);
      if (message) setError(message);
    } finally {
      setCategorizingId(null);
    }
  }

  async function autoCategorize() {
    if (autoCategorizing) return;
    setAutoCategorizing(true);
    setError(null);
    try {
      const message = await onAutoCategorize();
      if (message) setError(message);
    } finally {
      setAutoCategorizing(false);
    }
  }

  async function unbindProject(id: string) {
    setError(null);
    const message = await onUnbindProject(id);
    if (message) setError(message);
  }

  function startEdit(c: AssistantConversationSummary) {
    setError(null);
    setEditingId(c.id);
    setDraft(c.title ?? "新对话");
  }

  async function submitRename(id: string) {
    const title = draft.trim();
    if (!title || renaming) return;
    setRenaming(true);
    setError(null);
    try {
      const message = await onRename(id, title);
      if (message) {
        setError(message);
        return;
      }
      setEditingId(null);
    } finally {
      setRenaming(false);
    }
  }

  function requestDelete(c: AssistantConversationSummary) {
    if (busy) return;
    if (!window.confirm(`删除对话「${c.title ?? "新对话"}」？其中的消息会一并删除。`)) return;
    setEditingId(null);
    onDelete(c.id);
  }

  function openConversationMenu(
    event: { preventDefault: () => void; clientX: number; clientY: number; target: EventTarget | null },
    c: AssistantConversationSummary,
  ) {
    if (event.target instanceof Element && event.target.closest("input")) return;
    event.preventDefault();
    const title = c.title ?? "新对话";
    const entries: ContextMenuEntry[] = [
      {
        kind: "action",
        label: "切换到该对话",
        disabled: busy || c.id === activeId,
        onSelect: () => onSelect(c.id),
      },
      {
        kind: "action",
        label: "复制对话标题",
        onSelect: () => void copyTextToClipboard(title),
      },
      { kind: "separator" },
      {
        kind: "action",
        label: "重命名",
        disabled: busy,
        onSelect: () => startEdit(c),
      },
    ];
    if (c.contextProjectId) {
      entries.push({
        kind: "action",
        label: "设为未指定项目",
        disabled: busy,
        onSelect: () => void unbindProject(c.id),
      });
    }
    if (c.category) {
      entries.push({
        kind: "action",
        label: "清除分类",
        disabled: busy || categorizingId !== null,
        onSelect: () => void changeCategory(c.id, ""),
      });
    }
    entries.push({ kind: "separator" });
    entries.push({
      kind: "action",
      label: "删除对话",
      danger: true,
      disabled: busy,
      onSelect: () => requestDelete(c),
    });
    setContextMenu({ x: event.clientX, y: event.clientY, title: `对话 · ${title}`, entries });
  }

  function renderConversationRow(c: AssistantConversationSummary, showCategoryInput: boolean) {
    const active = c.id === activeId;
    if (editingId === c.id) {
      return (
        <li key={c.id} className="flex items-center gap-1.5 px-1 py-1">
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submitRename(c.id);
              }
              if (e.key === "Escape") {
                e.stopPropagation();
                setEditingId(null);
              }
            }}
            maxLength={60}
            aria-label="会话标题"
            className="ac-field min-w-0 flex-1 px-2 py-1 text-[13px]"
          />
          <button
            type="button"
            onClick={() => void submitRename(c.id)}
            disabled={renaming || !draft.trim()}
            className="ac-btn shrink-0 px-2 py-1 text-xs disabled:opacity-50"
          >
            保存
          </button>
          <button
            type="button"
            onClick={() => setEditingId(null)}
            className="ac-btn-ghost shrink-0 px-2 py-1 text-xs"
          >
            取消
          </button>
        </li>
      );
    }

    return (
      <li
        key={c.id}
        className="flex items-center gap-0.5"
        onContextMenu={(event) => openConversationMenu(event, c)}
      >
        <button
          type="button"
          onClick={() => onSelect(c.id)}
          disabled={busy}
          aria-current={active ? "true" : undefined}
          className={`assistant-conversation-row min-w-0 flex-1 truncate rounded px-2.5 py-1.5 text-left text-[13px] transition-colors disabled:opacity-60 ${
            active
              ? "assistant-conversation-row-active bg-primary-soft font-medium text-primary"
              : "text-ink hover:bg-surface"
          }`}
        >
          {c.title ?? "新对话"}
        </button>
        {showCategoryInput && (
          <CategoryEditor
            key={`${c.id}:${c.category ?? ""}`}
            value={c.category}
            busy={busy || categorizingId !== null}
            onCommit={(next) => void changeCategory(c.id, next ?? "")}
          />
        )}
        <button
          type="button"
          onClick={() => startEdit(c)}
          disabled={busy}
          aria-label="重命名对话"
          title="重命名"
          className="grid h-7 w-7 shrink-0 place-items-center rounded text-ink-faint transition-colors hover:bg-surface hover:text-ink disabled:opacity-50"
        >
          <svg
            viewBox="0 0 24 24"
            className="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M4 20h4l10-10-4-4L4 16v4Z" />
            <path d="M14 6l4 4" />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => requestDelete(c)}
          disabled={busy}
          aria-label="删除对话"
          title="删除"
          className="grid h-7 w-7 shrink-0 place-items-center rounded text-ink-faint transition-colors hover:bg-surface hover:text-high disabled:opacity-50"
        >
          <svg
            viewBox="0 0 24 24"
            className="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13" />
            <path d="M10 11v5M14 11v5" />
          </svg>
        </button>
      </li>
    );
  }

  return (
    <div id="assistant-conversation-list" className="space-y-2">
      {/* 浮层顶部紧凑 3 视角切换 + 自动归类入口 */}
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div
          role="tablist"
          aria-label="历史对话视图"
          className="assistant-popover-tabs inline-flex items-center gap-0.5 rounded-full p-0.5"
        >
          {(
            [
              { id: "project", label: "按项目" },
              { id: "category", label: "按分类" },
              { id: "tags", label: "消息标签" },
            ] as const
          ).map((tab) => {
            const active = viewMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setViewMode(tab.id)}
                className={`assistant-popover-tab rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  active ? "assistant-popover-tab-active text-ink" : "text-ink-faint hover:text-ink"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {viewMode === "category" && hasUncategorized && (
          <button
            type="button"
            onClick={() => void autoCategorize()}
            disabled={busy || autoCategorizing}
            title="按关键词给未分类的对话归类；手动分过类的不动"
            className="ac-btn-ghost inline-flex shrink-0 items-center gap-1 px-2 py-1 text-[11px] text-ink-soft disabled:opacity-50"
          >
            <svg
              viewBox="0 0 24 24"
              className="h-3 w-3 shrink-0"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M12 3l1.8 4.4L18.2 9l-4.4 1.8L12 15.2l-1.8-4.4L5.8 9l4.4-1.6L12 3z" />
              <path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z" />
            </svg>
            {autoCategorizing ? "归类中…" : "自动归类"}
          </button>
        )}
      </div>

      {viewMode === "tags" ? (
        <AssistantTagMessagesPanel busy={busy} onOpenMessage={onOpenMessage} />
      ) : conversations.length === 0 ? (
        <p className="px-2 py-2 text-xs text-ink-faint">还没有历史对话</p>
      ) : viewMode === "project" ? (
        <ul className="space-y-1.5">
          {projectGroups.map((group) => {
            const collapsed = Boolean(collapsedGroups[group.key]);
            return (
              <li key={group.key}>
                <button
                  type="button"
                  onClick={() => toggleGroup(group.key)}
                  aria-expanded={!collapsed}
                  className="assistant-group-header flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-[11px] text-ink-soft transition-colors hover:bg-surface/70 hover:text-ink"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className={`h-3 w-3 shrink-0 text-ink-faint transition-transform ${
                      collapsed ? "" : "rotate-90"
                    }`}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                  {group.projectId ? (
                    <svg
                      viewBox="0 0 24 24"
                      className="h-3.5 w-3.5 shrink-0 text-ink-faint"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden
                    >
                      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
                    </svg>
                  ) : (
                    <svg
                      viewBox="0 0 24 24"
                      className="h-3.5 w-3.5 shrink-0 text-ink-faint"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden
                    >
                      <path d="M4 13V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7" />
                      <path d="M4 13h4l2 3h4l2-3h4v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-5Z" />
                    </svg>
                  )}
                  <span className="min-w-0 flex-1 truncate font-medium">{group.label}</span>
                  <span className="shrink-0 text-ink-faint">{group.items.length}</span>
                </button>
                {!collapsed && (
                  <ul className="mt-0.5 space-y-0.5 pl-2">
                    {group.items.map((c) => renderConversationRow(c, false))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <>
          <datalist id={CATEGORY_DATALIST_ID}>
            {categoryOptions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <ul className="space-y-1.5">
            {categoryGroups.map(([category, items]) => (
              <li key={category ?? "__uncategorized"}>
                {showCategoryHeaders && (
                  <div className="flex items-baseline gap-1.5 px-2 pb-0.5 pt-0.5 text-[11px] text-ink-faint">
                    <span className="font-medium text-ink-soft">{categoryLabel(category)}</span>
                    <span>· {items.length}</span>
                  </div>
                )}
                <ul className="space-y-0.5">
                  {items.map((c) => renderConversationRow(c, true))}
                </ul>
              </li>
            ))}
          </ul>
        </>
      )}

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.title}
          entries={contextMenu.entries}
          onClose={() => setContextMenu(null)}
        />
      )}

      {error && <p className="px-2 text-xs text-high">{error}</p>}
    </div>
  );
}
