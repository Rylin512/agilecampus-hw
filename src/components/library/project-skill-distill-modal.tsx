"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { computeLineDiff } from "@/lib/text-diff";
import "./project-skill-distill.css";

type SnapshotResponse = {
  projectId: string;
  teamId: string;
  teamName: string;
  projectName: string;
  canEdit: boolean;
  itemId: string | null;
  folderId: string | null;
  filename: string;
  currentVersion: number;
  content: string;
  committedSkillDraftCount: number;
  completedTaskCount: number;
};

type PreviewResponse = {
  itemId: string;
  filename: string;
  baseVersion: number;
  originalContent: string;
  distilledContent: string;
  summary: string;
  warnings: string[];
  stats: {
    originalChars: number;
    distilledChars: number;
    originalLines: number;
    distilledLines: number;
    sourceProposalCount: number;
    sourceTaskCount: number;
  };
};

function IconLayers({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M8 2.2 13.8 5.2 8 8.2 2.2 5.2 8 2.2Z" />
      <path d="M2.2 8.2 8 11.2 13.8 8.2" />
      <path d="M2.2 11 8 14 13.8 11" />
    </svg>
  );
}

function IconSpark({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M8 2.2v2.4M8 11.4v2.4M2.2 8h2.4M11.4 8h2.4M4.1 4.1l1.7 1.7M10.2 10.2l1.7 1.7M11.9 4.1l-1.7 1.7M5.8 10.2l-1.7 1.7" />
    </svg>
  );
}

function IconCheck({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M3.2 8.4 6.5 11.6 12.8 4.8" />
    </svg>
  );
}

function IconAlert({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M8 2.4 14 13.2H2L8 2.4Z" />
      <path d="M8 6.4v3.1M8 11.4h.01" />
    </svg>
  );
}

function IconClose({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function IconExternal({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M6.5 3.5H3.5v9h9v-3" />
      <path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5" />
    </svg>
  );
}

export function ProjectSkillDistillModal({
  projectId,
  autoStartDistill = false,
  onClose,
  onSaved,
}: {
  projectId: string;
  /** 从资源库直接点「AI 归纳精简」时可自动发起第一阶段预览 */
  autoStartDistill?: boolean;
  onClose: () => void;
  onSaved?: (version: number) => void;
}) {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<SnapshotResponse | null>(null);
  const [loadingSnapshot, setLoadingSnapshot] = useState(true);
  const [includeCompletedTasks, setIncludeCompletedTasks] = useState(true);
  const [distilling, setDistilling] = useState(false);
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [viewTab, setViewTab] = useState<"diff" | "result">("diff");
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState("");

  const loadSnapshot = useCallback(async (): Promise<SnapshotResponse | null> => {
    setLoadingSnapshot(true);
    setError("");
    try {
      const res = await fetch(`/api/projects/${projectId}/skill/distill`, {
        cache: "no-store",
      });
      const data = (await res.json().catch(() => null)) as
        | (SnapshotResponse & { error?: string })
        | null;
      if (!res.ok || !data) {
        setError(data?.error ?? "无法加载项目 Skill 文档");
        return null;
      }
      setSnapshot(data);
      return data;
    } catch {
      setError("网络异常，无法加载项目 Skill 文档");
      return null;
    } finally {
      setLoadingSnapshot(false);
    }
  }, [projectId]);

  const runDistillPreview = useCallback(
    async (includeTasks: boolean) => {
      setDistilling(true);
      setError("");
      setSavedNotice("");
      try {
        const res = await fetch(`/api/projects/${projectId}/skill/distill`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "preview",
            includeCompletedTasks: includeTasks,
          }),
        });
        const data = (await res.json().catch(() => null)) as
          | (PreviewResponse & { error?: string })
          | null;
        if (!res.ok || !data) {
          setError(data?.error ?? "AI 归纳精简失败，请稍后重试");
          return;
        }
        setPreview(data);
        setViewTab("diff");
      } catch {
        setError("请求超时或网络异常，请稍后重试");
      } finally {
        setDistilling(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const snap = await loadSnapshot();
      if (!cancelled && snap && autoStartDistill && snap.canEdit) {
        await runDistillPreview(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [autoStartDistill, loadSnapshot, runDistillPreview]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !applying) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [applying, onClose]);

  const diff = useMemo(() => {
    if (!preview) return null;
    return computeLineDiff(preview.originalContent, preview.distilledContent);
  }, [preview]);

  async function applySave() {
    if (!preview) return;
    setApplying(true);
    setError("");
    try {
      const res = await fetch(`/api/projects/${projectId}/skill/distill`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "apply",
          itemId: preview.itemId,
          baseVersion: preview.baseVersion,
          content: preview.distilledContent,
          summary: preview.summary,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        version?: number;
        previousVersion?: number;
        error?: string;
      } | null;
      if (!res.ok || !data?.version) {
        setError(data?.error ?? "保存失败，请重试");
        return;
      }
      setPreview(null);
      setSavedNotice(
        `已覆盖保存为 v${data.version}（原 v${data.previousVersion} 已保留在资源库历史版本中，可随时回退）。`,
      );
      await loadSnapshot();
      onSaved?.(data.version);
      router.refresh();
    } catch {
      setError("网络异常，保存失败");
    } finally {
      setApplying(false);
    }
  }

  const libraryHref = snapshot
    ? snapshot.folderId
      ? `/teams/${snapshot.teamId}/library?folder=${snapshot.folderId}&fromProject=${snapshot.projectId}`
      : `/teams/${snapshot.teamId}/library?fromProject=${snapshot.projectId}`
    : null;

  return (
    <div
      className="skill-distill-backdrop fixed inset-0 z-50 grid place-items-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="项目 Skill 与 AI 归纳精简"
      onClick={() => {
        if (!applying) onClose();
      }}
    >
      <div
        className="skill-distill-modal glass-panel flex max-h-[90vh] w-[min(96vw,960px)] flex-col overflow-hidden rounded-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="skill-distill-accent-badge inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg">
              <IconLayers className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold">
                  {snapshot ? snapshot.filename : "项目 Skill 资产"}
                </h2>
                {snapshot && snapshot.currentVersion > 0 && (
                  <span className="skill-distill-accent-badge shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium">
                    v{snapshot.currentVersion}
                  </span>
                )}
                {snapshot && !snapshot.canEdit && (
                  <span className="rounded border border-line px-1.5 py-0.5 text-[11px] text-ink-faint">
                    只读
                  </span>
                )}
              </div>
              {snapshot && (
                <p className="truncate text-[11px] text-ink-faint">
                  团队资源库 / 项目 Skill · 已批准 Skill 提案 {snapshot.committedSkillDraftCount} 条 · 有效已完成任务 {snapshot.completedTaskCount} 条
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {libraryHref && (
              <Link
                href={libraryHref}
                onClick={onClose}
                className="skill-distill-btn-soft"
                title="在团队资源库「项目 Skill」文件夹查看历史版本与在线编辑"
              >
                <IconExternal className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">前往资源库</span>
              </Link>
            )}
            <button
              type="button"
              disabled={applying}
              onClick={onClose}
              aria-label="关闭弹窗"
              className="rounded-md p-1.5 text-ink-faint transition hover:text-ink disabled:opacity-40"
            >
              <IconClose />
            </button>
          </div>
        </header>

        {/* 操作控制条 */}
        {snapshot && snapshot.canEdit && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5 sm:px-5">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink-soft select-none">
              <input
                type="checkbox"
                checked={includeCompletedTasks}
                disabled={distilling || applying}
                onChange={(e) => setIncludeCompletedTasks(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-line accent-primary"
              />
              <span>
                顺带聚合最近 15 条已完成任务摘要（当前有效 {snapshot.completedTaskCount} 条）
              </span>
            </label>

            <div className="flex items-center gap-2">
              {preview && (
                <button
                  type="button"
                  disabled={distilling || applying}
                  onClick={() => setPreview(null)}
                  className="skill-distill-btn-soft"
                >
                  返回原文
                </button>
              )}
              <button
                type="button"
                disabled={distilling || applying}
                onClick={() => void runDistillPreview(includeCompletedTasks)}
                className="skill-distill-btn-primary"
              >
                <IconSpark className={distilling ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
                <span>
                  {distilling
                    ? "盘古正在归纳精简…"
                    : preview
                      ? "重新生成对比"
                      : "AI 归纳精简"}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* 主内容区 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5 sm:px-5">
          {error && (
            <div className="skill-distill-error mb-3 flex items-start gap-2 rounded-lg px-3 py-2 text-xs">
              <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {savedNotice && (
            <div className="skill-distill-panel mb-3 flex items-start gap-2 rounded-lg px-3 py-2 text-xs text-ink">
              <IconCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{savedNotice}</span>
            </div>
          )}

          {loadingSnapshot ? (
            <div className="grid place-items-center py-16 text-xs text-ink-faint">
              正在加载项目 Skill 文档…
            </div>
          ) : distilling ? (
            <div className="skill-distill-panel grid place-items-center gap-2 rounded-lg py-16 text-center">
              <IconSpark className="h-5 w-5 animate-spin text-ink-soft" />
              <p className="text-xs font-medium">
                华为云盘古正在聚合 SKILL.md、已批准沉淀与已完成任务摘要…
              </p>
              <p className="text-[11px] text-ink-faint">
                去重消歧同时严格保留所有命令、路径、阈值与报错关键词，约需 5–15 秒
              </p>
            </div>
          ) : preview && diff ? (
            <div className="space-y-3">
              {/* 整理摘要与统计 */}
              <div className="skill-distill-panel glass-card-readable rounded-lg p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold">整理摘要</span>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-faint">
                    <span>
                      字数 {preview.stats.originalChars} → {preview.stats.distilledChars}
                    </span>
                    <span>·</span>
                    <span>
                      行数 {preview.stats.originalLines} → {preview.stats.distilledLines}
                    </span>
                    <span>·</span>
                    <span className="skill-distill-diff-sign--add">+{diff.added}</span>
                    <span className="skill-distill-diff-sign--del">-{diff.removed}</span>
                  </div>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
                  {preview.summary}
                </p>
              </div>

              {preview.warnings.map((warn, idx) => (
                <div
                  key={idx}
                  className="skill-distill-warn flex items-start gap-2 rounded-lg px-3 py-2 text-xs"
                >
                  <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{warn}</span>
                </div>
              ))}

              {/* 视图切换：Diff 对比 / 精简全文 */}
              <div className="flex items-center justify-between gap-2">
                <div className="skill-distill-panel inline-flex rounded-lg p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setViewTab("diff")}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      viewTab === "diff" ? "skill-distill-tab-active" : "text-ink-faint"
                    }`}
                  >
                    新旧对比（Diff）
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewTab("result")}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      viewTab === "result" ? "skill-distill-tab-active" : "text-ink-faint"
                    }`}
                  >
                    精简后全文
                  </button>
                </div>
                <span className="text-[11px] text-ink-faint">
                  对比基线：v{preview.baseVersion}
                </span>
              </div>

              {viewTab === "diff" ? (
                <div className="skill-distill-panel overflow-hidden rounded-lg">
                  <div className="max-h-[44vh] overflow-auto py-1">
                    {diff.lines.map((line, i) => (
                      <div
                        key={i}
                        className={`skill-distill-diff-row px-2 ${
                          line.type === "add"
                            ? "skill-distill-diff-row--add"
                            : line.type === "del"
                              ? "skill-distill-diff-row--del"
                              : ""
                        }`}
                      >
                        <span className="select-none pr-2 text-right text-[11px] text-ink-faint">
                          {line.oldLineNo ?? ""}
                        </span>
                        <span className="select-none pr-2 text-right text-[11px] text-ink-faint">
                          {line.newLineNo ?? ""}
                        </span>
                        <span
                          className={`select-none font-semibold ${
                            line.type === "add"
                              ? "skill-distill-diff-sign--add"
                              : line.type === "del"
                                ? "skill-distill-diff-sign--del"
                                : "text-ink-faint"
                          }`}
                        >
                          {line.type === "add" ? "+" : line.type === "del" ? "-" : " "}
                        </span>
                        <span className="whitespace-pre-wrap break-all">{line.text || " "}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <pre className="skill-distill-panel max-h-[44vh] overflow-auto rounded-lg p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">
                  {preview.distilledContent}
                </pre>
              )}
            </div>
          ) : snapshot ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-[11px] text-ink-faint">
                <span>当前正文内容</span>
                <span>{snapshot.content.length} 字</span>
              </div>
              <pre className="skill-distill-panel max-h-[54vh] overflow-auto rounded-lg p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">
                {snapshot.content}
              </pre>
            </div>
          ) : null}
        </div>

        {/* 底栏：仅在生成了 Diff 预览后展示「覆盖保存为新版本」确认动作 */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3 sm:px-5">
          <span className="text-[11px] text-ink-faint">
            {preview
              ? "点击保存将生成新的历史版本，旧版本永不丢失，可在资源库一键恢复。"
              : snapshot?.canEdit
                ? "点击「AI 归纳精简」先生成新旧 Diff 对比，经你确认后才会写入资源库。"
                : "当前角色为只读权限，可浏览项目 Skill 正文或前往资源库下载。"}
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={applying}
              onClick={onClose}
              className="skill-distill-btn-soft"
            >
              关闭
            </button>
            {preview && snapshot?.canEdit && (
              <button
                type="button"
                disabled={applying || distilling}
                onClick={() => void applySave()}
                className="skill-distill-btn-primary"
              >
                <IconCheck className="h-3.5 w-3.5" />
                <span>{applying ? "正在保存新版本…" : "覆盖保存为新版本"}</span>
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
