"use client";

import { useEffect, useState } from "react";
import type { GeneratedFileEntry } from "@/lib/agent/assistant-panel-shared";
import { FileTypeIcon } from "@/components/file-type-icon";

/**
 * 浮层收纳的两个检索视图：
 * - `AssistantTagMessagesPanel`：嵌入历史对话浮层的「消息标签」视角，按我打过的私有标签检索并跳转定位；
 * - `AssistantFilesPopoverPanel`：挂在顶栏右侧「生成文件」图标按钮下的独立浮层，列出全部生成文件。
 */

type TagSummary = { tag: string; count: number };

type TaggedMessage = {
  messageId: string;
  conversationId: string;
  conversationTitle: string | null;
  content: string;
  createdAt: string; // ISO
  tags: string[];
};

function timeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function AssistantTagMessagesPanel({
  onOpenMessage,
  busy,
}: {
  /** 跳转到某条会话里的某条消息（外壳负责切换会话、关闭浮层并高亮定位） */
  onOpenMessage: (conversationId: string, messageId: string) => void;
  /** 外壳正在切换会话：暂时不让点结果 */
  busy: boolean;
}) {
  const [tags, setTags] = useState<TagSummary[] | null>(null);
  const [tagsLoading, setTagsLoading] = useState(false);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [tagMessages, setTagMessages] = useState<TaggedMessage[]>([]);
  const [tagMessagesLoading, setTagMessagesLoading] = useState(false);
  const [tagsError, setTagsError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/chat/tags");
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setTagsError(data.error ?? "加载标签失败");
          setTags([]);
          return;
        }
        if (Array.isArray(data.tags)) setTags(data.tags);
      } catch {
        if (!cancelled) {
          setTagsError("网络异常，请重试");
          setTags([]);
        }
      } finally {
        if (!cancelled) setTagsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function selectTag(tag: string) {
    if (selectedTag === tag) {
      setSelectedTag(null);
      setTagMessages([]);
      return;
    }
    setSelectedTag(tag);
    setTagMessagesLoading(true);
    setTagsError(null);
    try {
      const res = await fetch(`/api/chat/tags?tag=${encodeURIComponent(tag)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTagsError(data.error ?? "查询失败");
        return;
      }
      setTagMessages(Array.isArray(data.messages) ? data.messages : []);
    } catch {
      setTagsError("网络异常，请重试");
    } finally {
      setTagMessagesLoading(false);
    }
  }

  return (
    <div id="assistant-tag-board" className="space-y-1.5">
      {tags === null || tagsLoading ? (
        <p className="px-2 py-2 text-xs text-ink-faint">加载中…</p>
      ) : tags.length === 0 ? (
        <p className="px-2 py-2 text-xs text-ink-faint">
          还没有消息标签。在助手答复右上角点标签图标即可添加。
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5 px-1 py-1">
          {tags.map(({ tag, count }) => (
            <button
              key={tag}
              type="button"
              onClick={() => void selectTag(tag)}
              aria-pressed={selectedTag === tag}
              className={`assistant-tag-chip ac-badge ${
                selectedTag === tag
                  ? "assistant-tag-chip-active bg-primary text-white"
                  : "bg-surface text-ink-soft hover:bg-primary-soft hover:text-primary"
              }`}
            >
              {tag} <span className="opacity-70">· {count}</span>
            </button>
          ))}
        </div>
      )}

      {selectedTag && (
        <div className="border-t border-line pt-1.5">
          {tagMessagesLoading ? (
            <p className="px-2 py-1.5 text-xs text-ink-faint">查询中…</p>
          ) : tagMessages.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-ink-faint">这个标签下没有消息了</p>
          ) : (
            <ul className="space-y-0.5">
              {tagMessages.map((m) => (
                <li key={m.messageId}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onOpenMessage(m.conversationId, m.messageId)}
                    className="assistant-conversation-row w-full rounded px-2 py-1.5 text-left transition-colors hover:bg-surface disabled:opacity-60"
                    title="打开这条消息"
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 truncate text-[12px] font-medium text-ink">
                        {m.conversationTitle ?? "新对话"}
                      </span>
                      <span className="shrink-0 text-[11px] text-ink-faint">
                        {timeLabel(m.createdAt)}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-ink-soft">
                      {m.content.replace(/\s+/g, " ").trim().slice(0, 80) || "（空消息）"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {tagsError && <p className="px-2 py-1 text-[11px] text-high">{tagsError}</p>}
    </div>
  );
}

export function AssistantFilesPopoverPanel({
  files,
  loading,
  error,
  busy,
  onOpenMessage,
}: {
  files: GeneratedFileEntry[] | null;
  loading: boolean;
  error: string | null;
  busy: boolean;
  onOpenMessage: (conversationId: string, messageId: string) => void;
}) {
  return (
    <div id="assistant-file-board" className="space-y-1">
      <div className="flex items-center justify-between px-2 pb-1 pt-0.5">
        <span className="text-xs font-medium text-ink">生成文件</span>
        {files && files.length > 0 && (
          <span className="text-[11px] text-ink-faint">{files.length} 个</span>
        )}
      </div>

      {loading && files === null ? (
        <p className="px-2 py-2 text-xs text-ink-faint">加载中…</p>
      ) : files && files.length === 0 ? (
        <p className="px-2 py-2 text-xs text-ink-faint">
          还没有生成过文件。让助手写文档 / 表格 / PPT 后会出现在这里。
        </p>
      ) : (
        <ul className="space-y-0.5">
          {files?.map((f) => (
            <li
              key={f.url}
              className="assistant-conversation-row flex items-center gap-2 rounded px-1.5 py-1.5 transition-colors hover:bg-surface"
            >
              <button
                type="button"
                disabled={busy}
                onClick={() => onOpenMessage(f.conversationId, f.messageId)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:opacity-60"
                title="跳到生成它的那条答复"
              >
                <FileTypeIcon
                  filename={f.filename}
                  mimeType={f.mimeType}
                  className="h-8 w-8 shrink-0"
                />
                <span className="min-w-0">
                  <span className="block truncate text-[12px] font-medium text-ink">
                    {f.filename}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-ink-faint">
                    {f.conversationTitle ?? "新对话"} · {timeLabel(f.createdAt)} ·{" "}
                    {fmtSize(f.size)}
                  </span>
                </span>
              </button>
              <a
                href={f.url}
                download={f.filename}
                className="ac-btn-ghost shrink-0 px-2 py-1 text-[11px]"
                title="下载"
              >
                下载
              </a>
            </li>
          ))}
        </ul>
      )}

      {error && <p className="px-2 py-1 text-[11px] text-high">{error}</p>}
    </div>
  );
}
