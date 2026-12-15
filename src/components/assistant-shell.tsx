"use client";

import { usePathname, useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AgentChat, type ChatMessage } from "@/components/agent-chat";
import { AssistantConversations } from "@/components/assistant-conversations";
import { AssistantFilesPopoverPanel } from "@/components/assistant-boards";
import {
  ASSISTANT_CONVERSATION_COOKIE,
  ASSISTANT_COOKIE_MAX_AGE,
  ASSISTANT_RESET_EVENT,
  type AssistantConversationSummary,
  type GeneratedFileEntry,
} from "@/lib/agent/assistant-panel-shared";
import { projectIdFromPathname } from "@/lib/project-path";
import {
  ASSISTANT_PANEL_OPEN_EVENT,
  ASSISTANT_PROMPT_EVENT,
  MESSAGES_PANEL_OPEN_EVENT,
  type AssistantPromptDetail,
} from "@/lib/right-panels";
import { setRightPanelOpen } from "@/components/right-panel-push";
import { RightPanelResizeHandle } from "@/components/right-panel-width";

/**
 * 主界面右侧的 AI 助手面板（极简 2 层顶栏 + 互斥浮层收纳 + 按项目持久化归类）。
 *
 * 布局口径：**桌面端挤压内容**（面板常驻右列，正文与顶栏一起变窄）；
 * **移动端覆盖**（全屏面板 + 遮罩）；**整页模式**通过 Portal 复用同一份 `panelBody`。
 *
 * 浮层定位：2 层顶栏外层为 `relative` 容器，历史对话与生成文件浮层使用
 * `absolute inset-x-0 top-full z-30` 悬浮覆盖在聊天区上方，不挤压文档流，
 * 同时规避抽屉 `transform` / `backdrop-filter` / `overflow: hidden` 带来的 fixed 定位偏移与裁切。
 */

export type AssistantMode = "drawer" | "page";
type AssistantPopover = "history" | "files" | null;

type AssistantUi = {
  mode: AssistantMode;
  open: boolean;
  setOpen: (open: boolean) => void;
  openAssistant: () => void;
  switchMode: () => void;
  registerPageSlot: (el: HTMLDivElement | null) => void;
};

const ASSISTANT_MODE_STORAGE_KEY = "ac_assistant_mode";
const ASSISTANT_MODE_LISTENERS = new Set<() => void>();

function subscribeAssistantMode(onChange: () => void): () => void {
  ASSISTANT_MODE_LISTENERS.add(onChange);
  const onStorage = (e: StorageEvent) => {
    if (e.key === ASSISTANT_MODE_STORAGE_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    ASSISTANT_MODE_LISTENERS.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

function getAssistantModeSnapshot(): AssistantMode {
  try {
    return window.localStorage.getItem(ASSISTANT_MODE_STORAGE_KEY) === "page"
      ? "page"
      : "drawer";
  } catch {
    return "drawer";
  }
}

function getServerAssistantModeSnapshot(): AssistantMode {
  return "drawer";
}

function persistAssistantMode(next: AssistantMode) {
  try {
    window.localStorage.setItem(ASSISTANT_MODE_STORAGE_KEY, next);
  } catch {
    // 存不了就只在本次会话内生效
  }
  ASSISTANT_MODE_LISTENERS.forEach((cb) => cb());
}

const AssistantUiContext = createContext<AssistantUi | null>(null);

export function useAssistantUi(): AssistantUi | null {
  return useContext(AssistantUiContext);
}

function activityTime(c: AssistantConversationSummary): number {
  return Date.parse(c.lastMessageAt ?? c.createdAt);
}

/** 「最近用过」在前；同一时刻按创建时间、id 兜底，保证顺序稳定 */
function sortConversations(
  list: AssistantConversationSummary[],
): AssistantConversationSummary[] {
  return [...list].sort((a, b) => {
    const byActivity = activityTime(b) - activityTime(a);
    if (byActivity !== 0) return byActivity;
    const byCreated = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (byCreated !== 0) return byCreated;
    return b.id.localeCompare(a.id);
  });
}

function upsertConversation(
  list: AssistantConversationSummary[],
  incoming: AssistantConversationSummary,
): AssistantConversationSummary[] {
  return sortConversations([...list.filter((c) => c.id !== incoming.id), incoming]);
}

/** cookie 只是「上次看的是哪条」的提示，服务端会校验归属；uuid 本身不敏感 */
function rememberConversation(id: string | null) {
  document.cookie = id
    ? `${ASSISTANT_CONVERSATION_COOKIE}=${id}; path=/; max-age=${ASSISTANT_COOKIE_MAX_AGE}; samesite=lax`
    : `${ASSISTANT_CONVERSATION_COOKIE}=; path=/; max-age=0; samesite=lax`;
}

export function AssistantShell({
  initialConversations,
  initialActiveId,
  initialMessages,
  projects,
  children,
}: {
  /** 会话列表（服务端按最近活动排好） */
  initialConversations: AssistantConversationSummary[];
  /** 上次看的那条；没有会话时为 null */
  initialActiveId: string | null;
  /** 当前会话最近 200 条消息的一次性种子；之后由 AgentChat 自己维护 */
  initialMessages: ChatMessage[];
  /** 我参与中的项目，供面板里的「项目上下文」下拉选择（服务端只传 id 与名字） */
  projects: Array<{ id: string; name: string }>;
  children: ReactNode;
}) {
  const mode = useSyncExternalStore(
    subscribeAssistantMode,
    getAssistantModeSnapshot,
    getServerAssistantModeSnapshot,
  );
  const [open, setOpen] = useState(false);
  const [pageSlotEl, setPageSlotEl] = useState<HTMLDivElement | null>(null);
  const router = useRouter();
  const pathname = usePathname();
  const pathProjectId = projectIdFromPathname(pathname);

  const drawerVisible = mode === "drawer" && open && pathname !== "/assistant";
  const isPageActive = mode === "page" && pathname === "/assistant" && pageSlotEl !== null;

  // 记录进整页助手之前的页面；切回浮窗时弹回上一页（兜底工作台）
  const returnPathRef = useRef<string | null>(null);
  useEffect(() => {
    if (pathname !== "/assistant") returnPathRef.current = pathname;
  }, [pathname]);

  // drawer 模式下落在 /assistant：弹回上一页并打开右侧浮窗
  useEffect(() => {
    if (mode !== "drawer" || pathname !== "/assistant") return;
    const t = setTimeout(() => {
      setOpen(true);
      router.replace(returnPathRef.current ?? "/dashboard");
    }, 0);
    return () => clearTimeout(t);
  }, [mode, pathname, router]);

  const registerPageSlot = useCallback((el: HTMLDivElement | null) => {
    setPageSlotEl(el);
  }, []);

  const [autoPrompt, setAutoPrompt] = useState<{ text: string; nonce: number } | null>(null);
  const autoPromptSeq = useRef(0);

  const [conversations, setConversations] = useState(initialConversations);
  const [activeId, setActiveId] = useState<string | null>(initialActiveId);
  const [seedMessages, setSeedMessages] = useState<ChatMessage[]>(initialMessages);
  const [viewKey, setViewKey] = useState(0);
  /** AgentChat 里有请求在飞（发送/删除）——此时禁止切会话 */
  const [sessionBusy, setSessionBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [bindingProject, setBindingProject] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  /** 空态（尚未落库任何会话）时的草稿项目绑定：undefined 表示跟随当前页面路径 */
  const [draftProjectId, setDraftProjectId] = useState<string | null | undefined>(undefined);
  /** 互斥浮层：历史对话 / 生成文件 */
  const [activePopover, setActivePopover] = useState<AssistantPopover>(null);
  const headerWrapRef = useRef<HTMLDivElement | null>(null);

  /** 「按标签查历史」或「生成文件」点中的消息：切到会话后由 AgentChat 滚动定位 */
  const [focusMessage, setFocusMessage] = useState<
    { messageId: string; nonce: number } | null
  >(null);
  const focusNonce = useRef(0);
  const switchSeq = useRef(0);
  const viewKeyRef = useRef(viewKey);

  /** 「生成文件」列表与角标计数 */
  const [filesVersion, setFilesVersion] = useState(0);
  const [generatedFiles, setGeneratedFiles] = useState<GeneratedFileEntry[] | null>(null);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);

  useEffect(() => {
    viewKeyRef.current = viewKey;
  }, [viewKey]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId],
  );
  const activeTitle = activeConversation?.title ?? "新对话";

  // 已落库会话读取其持久化的 contextProjectId；空态尚未建会话时取草稿或当前页面项目
  const focusProjectId = activeConversation
    ? activeConversation.contextProjectId
    : draftProjectId !== undefined
      ? draftProjectId
      : pathProjectId;

  const focusProjectName = useMemo(() => {
    if (!focusProjectId) return null;
    if (
      activeConversation?.contextProjectId === focusProjectId &&
      activeConversation.contextProjectName
    ) {
      return activeConversation.contextProjectName;
    }
    return projects.find((p) => p.id === focusProjectId)?.name ?? null;
  }, [focusProjectId, activeConversation, projects]);

  // 静默刷新「生成文件」数量角标（挂载时 + 助手生成文件后）
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/chat/files");
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        if (!cancelled && Array.isArray(data.files)) setGeneratedFiles(data.files);
      } catch {
        // 静默失败，打开浮层时会再拉并提示错误
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [filesVersion]);

  async function refreshGeneratedFiles() {
    setFilesLoading(true);
    setFilesError(null);
    try {
      const res = await fetch("/api/chat/files");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFilesError(data.error ?? "加载文件失败");
        return;
      }
      if (Array.isArray(data.files)) setGeneratedFiles(data.files);
    } catch {
      setFilesError("网络异常，请重试");
    } finally {
      setFilesLoading(false);
    }
  }

  // 点击浮层外部自动关闭（放行 portal 挂载的右键菜单 [role="menu"]）
  useEffect(() => {
    if (!activePopover) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (headerWrapRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[role="menu"]')) return;
      setActivePopover(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [activePopover]);

  // 按 Escape：优先关闭已打开浮层并阻止冒泡，严禁误关整个右侧抽屉
  useEffect(() => {
    if (!activePopover) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // 如果焦点在浮层内的输入框（如重命名 / 分类编辑），交给输入框自己先处理 Escape
      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLInputElement &&
        headerWrapRef.current?.contains(activeEl)
      ) {
        return;
      }
      e.stopPropagation();
      setActivePopover(null);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [activePopover]);

  // 浮层未打开时，Escape 收起右侧抽屉
  useEffect(() => {
    if (!drawerVisible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerVisible]);

  // 移动端覆盖式抽屉锁背景滚动
  useEffect(() => {
    if (!drawerVisible) return;
    const mq = window.matchMedia("(max-width: 1023px)");
    const previous = document.body.style.overflow;
    const apply = () => {
      document.body.style.overflow = mq.matches ? "hidden" : previous;
    };
    apply();
    mq.addEventListener("change", apply);
    return () => {
      mq.removeEventListener("change", apply);
      document.body.style.overflow = previous;
    };
  }, [drawerVisible]);

  // 设置页重置聊天记录后清空本地状态
  useEffect(() => {
    const onReset = () => {
      switchSeq.current += 1;
      setConversations([]);
      setSeedMessages([]);
      setActiveId(null);
      setViewKey((k) => k + 1);
      setSessionBusy(false);
      setSwitching(false);
      setSwitchError(null);
      setActivePopover(null);
      setDraftProjectId(undefined);
      rememberConversation(null);
    };
    window.addEventListener(ASSISTANT_RESET_EVENT, onReset);
    return () => window.removeEventListener(ASSISTANT_RESET_EVENT, onReset);
  }, []);

  // 与消息浮窗互斥
  useEffect(() => {
    if (drawerVisible) window.dispatchEvent(new Event(ASSISTANT_PANEL_OPEN_EVENT));
  }, [drawerVisible]);

  useLayoutEffect(() => {
    setRightPanelOpen("assistant", drawerVisible);
  }, [drawerVisible]);
  useLayoutEffect(() => () => setRightPanelOpen("assistant", false), []);
  useEffect(() => {
    const close = () => {
      setActivePopover(null);
      setOpen(false);
    };
    window.addEventListener(MESSAGES_PANEL_OPEN_EVENT, close);
    return () => window.removeEventListener(MESSAGES_PANEL_OPEN_EVENT, close);
  }, []);

  // 页面里「带着一句话」唤起助手
  useEffect(() => {
    const onPrompt = (event: Event) => {
      const detail = (event as CustomEvent<AssistantPromptDetail>).detail;
      const text = typeof detail?.text === "string" ? detail.text.trim() : "";
      if (!text) return;
      if (mode === "page") {
        router.push("/assistant");
      } else {
        setOpen(true);
      }
      autoPromptSeq.current += 1;
      setAutoPrompt({ text, nonce: autoPromptSeq.current });
    };
    window.addEventListener(ASSISTANT_PROMPT_EVENT, onPrompt);
    return () => window.removeEventListener(ASSISTANT_PROMPT_EVENT, onPrompt);
  }, [mode, router]);

  function applyConversation(id: string, messages: ChatMessage[]) {
    setSeedMessages(messages);
    setActiveId(id);
    setViewKey((k) => k + 1);
    rememberConversation(id);
  }

  async function selectConversation(id: string) {
    setActivePopover(null);
    if (sessionBusy || switching || id === activeId) return;
    const seq = ++switchSeq.current;
    setSwitching(true);
    setSwitchError(null);
    try {
      const res = await fetch(`/api/chat/conversations/${id}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "加载对话失败");
      if (seq !== switchSeq.current) return;
      if (data.conversation) {
        setConversations((prev) => upsertConversation(prev, data.conversation));
      }
      applyConversation(id, Array.isArray(data.messages) ? data.messages : []);
    } catch (e) {
      if (seq === switchSeq.current) {
        setSwitchError(e instanceof Error ? e.message : "加载对话失败");
      }
    } finally {
      if (seq === switchSeq.current) setSwitching(false);
    }
  }

  /** 标签检索或生成文件点选一条历史消息：关闭浮层、切会话并滚动高亮 */
  function openTaggedMessage(conversationId: string, messageId: string) {
    setActivePopover(null);
    focusNonce.current += 1;
    setFocusMessage({ messageId, nonce: focusNonce.current });
    if (conversationId !== activeId) void selectConversation(conversationId);
  }

  async function createConversation() {
    if (sessionBusy || switching) return;
    setActivePopover(null);
    const seq = ++switchSeq.current;
    setSwitching(true);
    setSwitchError(null);
    const initialContextProjectId = focusProjectId ?? null;
    try {
      const res = await fetch("/api/chat/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contextProjectId: initialContextProjectId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "新建对话失败");
      if (seq !== switchSeq.current) return;

      const conv = data.conversation as AssistantConversationSummary;
      setConversations((prev) => upsertConversation(prev, conv));
      if (conv.id !== activeId) {
        applyConversation(conv.id, []);
      } else {
        rememberConversation(conv.id);
      }
    } catch (e) {
      if (seq === switchSeq.current) {
        setSwitchError(e instanceof Error ? e.message : "新建对话失败");
      }
    } finally {
      if (seq === switchSeq.current) setSwitching(false);
    }
  }

  /** 持久化修改某条会话的项目归属（null = 未指定项目） */
  async function bindConversationProject(
    id: string,
    projectId: string | null,
  ): Promise<string | null> {
    setBindingProject(true);
    setSwitchError(null);
    try {
      const res = await fetch(`/api/chat/conversations/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contextProjectId: projectId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? "更新项目归属失败";
        setSwitchError(msg);
        return msg;
      }
      if (data.conversation) {
        setConversations((prev) => upsertConversation(prev, data.conversation));
      }
      return null;
    } catch {
      const msg = "网络异常，请重试";
      setSwitchError(msg);
      return msg;
    } finally {
      setBindingProject(false);
    }
  }

  function handleProjectSelectChange(rawValue: string) {
    const nextProjectId = rawValue || null;
    if (activeId) {
      void bindConversationProject(activeId, nextProjectId);
    } else {
      setDraftProjectId(nextProjectId);
    }
  }

  function handleTurnPersisted(
    info: {
      conversationId: string;
      conversationTitle: string | null;
      conversationCategory: string | null;
      conversationContextProjectId: string | null;
      conversationContextProjectName: string | null;
      conversationCreatedAt: string;
      lastMessageAt: string;
    },
    sourceView: number,
  ) {
    if (sourceView !== viewKeyRef.current) return;
    setConversations((prev) =>
      upsertConversation(prev, {
        id: info.conversationId,
        title: info.conversationTitle,
        category: info.conversationCategory,
        contextProjectId: info.conversationContextProjectId,
        contextProjectName: info.conversationContextProjectName,
        createdAt: info.conversationCreatedAt,
        lastMessageAt: info.lastMessageAt,
      }),
    );
    setActiveId((prev) => prev ?? info.conversationId);
    rememberConversation(info.conversationId);
  }

  function handleTurnDeleted(info: {
    conversationId: string;
    lastMessageAt: string | null;
  }) {
    setConversations((prev) =>
      sortConversations(
        prev.map((c) =>
          c.id === info.conversationId
            ? { ...c, lastMessageAt: info.lastMessageAt }
            : c,
        ),
      ),
    );
  }

  async function categorizeConversation(
    id: string,
    category: string | null,
  ): Promise<string | null> {
    try {
      const res = await fetch(`/api/chat/conversations/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return data.error ?? "分类失败";
      if (data.conversation) {
        setConversations((prev) => upsertConversation(prev, data.conversation));
      }
      return null;
    } catch {
      return "网络异常，请重试";
    }
  }

  async function autoCategorizeConversations(): Promise<string | null> {
    try {
      const res = await fetch("/api/chat/conversations/categorize", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return data.error ?? "自动归类失败";
      if (Array.isArray(data.conversations)) {
        setConversations(sortConversations(data.conversations));
      }
      return null;
    } catch {
      return "网络异常，请重试";
    }
  }

  async function renameConversation(id: string, title: string): Promise<string | null> {
    try {
      const res = await fetch(`/api/chat/conversations/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return data.error ?? "改名失败";
      if (data.conversation) {
        setConversations((prev) => upsertConversation(prev, data.conversation));
      }
      return null;
    } catch {
      return "网络异常，请重试";
    }
  }

  async function deleteConversation(id: string) {
    if (sessionBusy || switching) return;
    const seq = ++switchSeq.current;
    setSwitching(true);
    setSwitchError(null);
    try {
      const res = await fetch(`/api/chat/conversations/${id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSwitchError(data.error ?? "删除失败");
        return;
      }

      const remaining = sortConversations(conversations.filter((c) => c.id !== id));
      setConversations(remaining);

      if (id !== activeId) return;

      const next = remaining[0];
      if (!next) {
        setSeedMessages([]);
        setActiveId(null);
        setViewKey((k) => k + 1);
        rememberConversation(null);
        return;
      }

      const nextRes = await fetch(`/api/chat/conversations/${next.id}`);
      const nextData = await nextRes.json().catch(() => ({}));
      if (seq !== switchSeq.current) return;
      if (!nextRes.ok) {
        setSwitchError(nextData.error ?? "加载对话失败");
        setSeedMessages([]);
        setActiveId(null);
        setViewKey((k) => k + 1);
        rememberConversation(null);
        return;
      }
      if (nextData.conversation) {
        setConversations((prev) => upsertConversation(prev, nextData.conversation));
      }
      applyConversation(next.id, Array.isArray(nextData.messages) ? nextData.messages : []);
    } catch {
      if (seq === switchSeq.current) setSwitchError("网络异常，请重试");
    } finally {
      if (seq === switchSeq.current) setSwitching(false);
    }
  }

  async function syncActiveConversation() {
    if (!activeId || sessionBusy) return;
    const seq = ++switchSeq.current;
    try {
      const res = await fetch(`/api/chat/conversations/${activeId}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || seq !== switchSeq.current) return;
      if (data.conversation) {
        setConversations((prev) => upsertConversation(prev, data.conversation));
      }
      applyConversation(activeId, Array.isArray(data.messages) ? data.messages : []);
    } catch {
      // 静默
    }
  }

  function openAssistant() {
    if (mode === "page") {
      router.push("/assistant");
      return;
    }
    setOpen(true);
  }

  function switchMode() {
    if (sessionBusy) return;
    setActivePopover(null);
    void syncActiveConversation();
    if (mode === "drawer") {
      persistAssistantMode("page");
      setOpen(false);
      router.push("/assistant");
    } else {
      persistAssistantMode("drawer");
      setOpen(true);
    }
  }

  function toggleFilesPopover() {
    if (activePopover === "files") {
      setActivePopover(null);
      return;
    }
    setActivePopover("files");
    void refreshGeneratedFiles();
  }

  const archivedBoundProject = useMemo(() => {
    if (!focusProjectId) return null;
    if (projects.some((p) => p.id === focusProjectId)) return null;
    return {
      id: focusProjectId,
      name: focusProjectName ?? "已归档项目",
    };
  }, [focusProjectId, focusProjectName, projects]);

  const filesCount = generatedFiles?.length ?? 0;

  const panelBody = useMemo(
    () => (
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3.5 lg:px-4">
        {/* 2 层极简顶栏 + 互斥浮层定位锚点（relative 容器，浮层向下覆盖聊天区不挤压） */}
        <div ref={headerWrapRef} className="assistant-header-wrap relative shrink-0">
          {/* 第 1 层（~44px）：历史对话下拉 + 新建对话 | 生成文件角标 + 切换整页 + 关闭 × */}
          <div
            className="assistant-topbar flex h-11 items-center justify-between gap-2"
            data-tutorial="assistant-conversations"
          >
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  setActivePopover((prev) => (prev === "history" ? null : "history"))
                }
                aria-expanded={activePopover === "history"}
                aria-controls="assistant-conversation-list"
                data-tutorial="assistant-history"
                className={`assistant-history-trigger flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium text-ink transition-colors ${
                  activePopover === "history" ? "assistant-trigger-open" : ""
                }`}
                title={`切换历史对话（当前：${activeTitle}）`}
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-3.5 w-3.5 shrink-0 text-ink-soft"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M21 12a8.5 8.5 0 0 1-12.5 7.5L3 21l1.6-4.7A8.5 8.5 0 1 1 21 12Z" />
                </svg>
                <span className="truncate">{activeTitle}</span>
                <svg
                  viewBox="0 0 24 24"
                  className={`h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform ${
                    activePopover === "history" ? "rotate-180" : ""
                  }`}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>

              <button
                type="button"
                onClick={() => void createConversation()}
                disabled={sessionBusy || switching}
                data-tutorial="assistant-new"
                aria-label="新建对话"
                title="新建对话"
                className="assistant-icon-btn grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors disabled:opacity-50"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-4 w-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={toggleFilesPopover}
                aria-expanded={activePopover === "files"}
                aria-controls="assistant-file-board"
                data-tutorial="assistant-files"
                aria-label={filesCount > 0 ? `生成文件（${filesCount} 个）` : "生成文件"}
                title={filesCount > 0 ? `生成文件（${filesCount} 个）` : "生成文件"}
                className={`assistant-icon-btn relative grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors ${
                  activePopover === "files" ? "assistant-trigger-open text-primary" : ""
                }`}
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-4 w-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
                  <path d="M14 3v5h5M9 13h6M9 17h6" />
                </svg>
                {filesCount > 0 && (
                  <span className="assistant-files-badge pointer-events-none absolute -right-0.5 -top-0.5 grid min-w-[1rem] place-items-center rounded-full px-1 text-[10px] font-semibold leading-4">
                    {filesCount > 99 ? "99+" : filesCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                disabled={sessionBusy}
                onClick={switchMode}
                data-tutorial="assistant-mode-toggle"
                aria-label={isPageActive ? "切换为浮窗" : "切换为整页"}
                title={
                  isPageActive
                    ? "收进右侧浮窗并固定为浮窗模式，回到进助手前的页面"
                    : "展开为整页 AI 助手并固定为整页模式"
                }
                className="assistant-icon-btn inline-flex h-8 items-center gap-1 rounded-full px-2 text-xs text-ink-soft transition-colors disabled:opacity-50"
              >
                {isPageActive ? (
                  <svg
                    viewBox="0 0 24 24"
                    className="h-3.5 w-3.5 shrink-0"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <rect x="3" y="4" width="18" height="16" rx="2" />
                    <path d="M15 4v16" />
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 24 24"
                    className="h-3.5 w-3.5 shrink-0"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="M8 3H5a2 2 0 0 0-2 2v3" />
                    <path d="M16 3h3a2 2 0 0 1 2 2v3" />
                    <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
                    <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
                  </svg>
                )}
                <span className="hidden sm:inline">
                  {isPageActive ? "浮窗" : "整页"}
                </span>
              </button>

              {!isPageActive && (
                <button
                  type="button"
                  onClick={() => {
                    setActivePopover(null);
                    setOpen(false);
                  }}
                  aria-label="收起助手"
                  title="收起助手"
                  className="assistant-icon-btn grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-faint transition-colors hover:text-ink"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="h-4 w-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    aria-hidden
                  >
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              )}
            </div>
          </div>

          {/* 第 2 层（~36px）：单行紧凑项目绑定条，切换即持久化归属 */}
          <label
            className="assistant-project-bar flex h-9 items-center gap-2 text-xs text-ink-soft"
            data-tutorial="assistant-project-context"
          >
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
            <span className="shrink-0 text-ink-faint">项目上下文</span>
            <select
              value={focusProjectId ?? ""}
              onChange={(e) => handleProjectSelectChange(e.target.value)}
              disabled={sessionBusy || switching || bindingProject}
              aria-label="选择项目的上下文"
              className="assistant-project-select ac-field h-7 min-w-0 flex-1 py-0 text-xs disabled:opacity-60"
            >
              <option value="">未指定项目</option>
              {archivedBoundProject && (
                <option value={archivedBoundProject.id}>
                  {archivedBoundProject.name}（已归档）
                </option>
              )}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>

          {/* 互斥浮层：悬浮覆盖聊天区顶部，不挤压文档流 */}
          {activePopover && (
            <div
              role="dialog"
              aria-label={activePopover === "history" ? "历史对话" : "生成文件"}
              className="assistant-popover absolute inset-x-0 top-full z-30 mt-1.5 max-h-[60vh] overflow-y-auto rounded-2xl p-2 [scrollbar-gutter:stable]"
            >
              {activePopover === "history" ? (
                <AssistantConversations
                  conversations={conversations}
                  projects={projects}
                  activeId={activeId}
                  busy={sessionBusy || switching}
                  onSelect={(id) => void selectConversation(id)}
                  onOpenMessage={openTaggedMessage}
                  onRename={renameConversation}
                  onDelete={(id) => void deleteConversation(id)}
                  onCategorize={categorizeConversation}
                  onAutoCategorize={autoCategorizeConversations}
                  onUnbindProject={(id) => bindConversationProject(id, null)}
                />
              ) : (
                <AssistantFilesPopoverPanel
                  files={generatedFiles}
                  loading={filesLoading}
                  error={filesError}
                  busy={sessionBusy || switching}
                  onOpenMessage={openTaggedMessage}
                />
              )}
            </div>
          )}
        </div>

        {switchError && <p className="shrink-0 text-xs text-high">{switchError}</p>}

        <div className="min-h-0 flex-1">
          <AgentChat
            key={viewKey}
            scope="personal"
            projectId={focusProjectId ?? undefined}
            conversationId={activeId ?? undefined}
            initialMessages={seedMessages}
            disabled={switching}
            hideHeader
            autoPrompt={autoPrompt ?? undefined}
            onAutoPromptDone={() => setAutoPrompt(null)}
            onBusyChange={setSessionBusy}
            onTurnPersisted={(info) => handleTurnPersisted(info, viewKey)}
            onTurnDeleted={handleTurnDeleted}
            onFilesGenerated={() => setFilesVersion((v) => v + 1)}
            focusMessage={focusMessage ?? undefined}
            title="AI 助手"
            subtitle={
              focusProjectName
                ? `只属于你的对话 · 已归属「${focusProjectName}」`
                : "只属于你的对话"
            }
            emptyHint="问我手上任意项目的事。在上方选定项目后，当前对话会持久化归属到该项目，并自动带上它的动态、留言与任务。"
            placeholder="问点什么，或交代一句让我记住…"
          />
        </div>
      </div>
    ),
    // 正文里的回调都是普通闭包，它们读的状态已全部列在依赖里
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      conversations,
      activeId,
      activeTitle,
      seedMessages,
      viewKey,
      sessionBusy,
      switching,
      bindingProject,
      switchError,
      activePopover,
      generatedFiles,
      filesLoading,
      filesError,
      filesCount,
      focusMessage,
      autoPrompt,
      focusProjectId,
      focusProjectName,
      archivedBoundProject,
      isPageActive,
      mode,
      projects,
      draftProjectId,
      pathProjectId,
    ],
  );

  return (
    <AssistantUiContext.Provider
      value={{ mode, open, setOpen, openAssistant, switchMode, registerPageSlot }}
    >
      {children}

      {/* 整页模式：把同一套 AI 助手正文直接挂载到 /assistant 页面的居中容器 */}
      {isPageActive && pageSlotEl && createPortal(panelBody, pageSlotEl)}

      {/* 移动端遮罩；桌面端正文已被挤开，不需要 */}
      {drawerVisible && (
        <div
          aria-hidden
          onClick={() => {
            setActivePopover(null);
            setOpen(false);
          }}
          className="ac-backdrop-in fixed inset-0 z-30 bg-ink/40 backdrop-blur-sm lg:hidden"
        />
      )}

      <aside
        id="assistant-panel"
        aria-label="AI 助手"
        data-tutorial="assistant-panel"
        aria-hidden={!drawerVisible}
        inert={!drawerVisible}
        className={`assistant-panel fixed inset-y-0 right-0 z-40 flex w-full max-w-[630px] flex-col border-l border-line bg-surface shadow-pop transition-transform duration-300 ease-out lg:w-[var(--right-panel-width)] lg:max-w-none ${
          drawerVisible ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <RightPanelResizeHandle label="AI 助手" />
        {!isPageActive && panelBody}
      </aside>
    </AssistantUiContext.Provider>
  );
}

/** 顶栏里的开关。按钮在 layout 的服务端子树里，靠 context 连到 AssistantShell。 */
export function AssistantToggle() {
  const ui = useContext(AssistantUiContext);
  const pathname = usePathname();
  if (!ui) return null;

  const active =
    ui.mode === "drawer"
      ? ui.open && pathname !== "/assistant"
      : pathname.startsWith("/assistant");

  return (
    <button
      type="button"
      aria-label="AI 助手"
      aria-expanded={ui.mode === "drawer" ? ui.open : undefined}
      aria-controls={ui.mode === "drawer" ? "assistant-panel" : undefined}
      data-tutorial="assistant-toggle"
      onClick={() =>
        ui.mode === "drawer" ? ui.setOpen(!ui.open) : ui.openAssistant()
      }
      className={`ac-btn-ghost inline-flex items-center gap-1.5 ${
        active ? "bg-primary-soft text-primary" : ""
      }`}
    >
      <svg
        viewBox="0 0 24 24"
        className="h-4 w-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M12 3l1.8 4.9 4.9 1.8-4.9 1.8L12 16.4l-1.8-4.9L5.3 9.7l4.9-1.8L12 3Z" />
        <path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" />
      </svg>
      <span className="hidden sm:inline">AI 助手</span>
    </button>
  );
}
