"use client";

import { Fragment, useMemo, useState, useSyncExternalStore } from "react";
import type {
  GuardrailCheckItem,
  ProposalOperation,
  ProposalView,
  TokenScope,
} from "@/lib/proposals/types";

/**
 * 设置页的「开放控制台」：MCP 接入配置、全平台工具目录、幽灵模式现场试跑。
 *
 * 只做展示与交互，不碰服务端模块——工具目录、参数清单、标签文案都由页面（服务端组件）
 * 以纯数据传入，免得把 platform-actions 连带的数据库代码打进浏览器包。
 * 样式只用语义令牌与 .ac-* 共享类，Soft UI 与暗夜玻璃两套主题自动各归各的样子。
 */

export type McpHubParam = {
  name: string;
  type: string;
  required: boolean;
  description?: string;
};

export type McpHubTool = {
  toolName: string;
  action: string;
  description: string;
  access: "read" | "write" | "destructive";
  domain: string;
  ghostCapable: boolean;
  scope: TokenScope;
  /** 入参清单，供「参数预览」展示 */
  params: McpHubParam[];
};

export type McpHubLabels = {
  domain: Record<string, string>;
  scope: Record<TokenScope, string>;
};

type ProjectOption = { id: string; name: string };
type TaskOption = { id: string; title: string; projectName: string };

type Props = {
  /** 站点对外地址的兜底值（AGILECAMPUS_URL）；浏览器里一律以当前站点为准 */
  baseUrl: string;
  tools: McpHubTool[];
  labels: McpHubLabels;
  projects: ProjectOption[];
  /** 分配给我的顶层任务，供现场试跑挑选 */
  tasks: TaskOption[];
};

// ------------------------------------------------------------------ 站点地址

// 「当前站点 URL」要到了浏览器里才知道：服务端渲染先给兜底值，
// 水合后 React 自己换成浏览器值——不用在 effect 里 setState，也不会报水合不一致。
const subscribeToNothing = () => () => {};

/** 当前站点地址（不带末尾斜杠）：浏览器里取页面 origin，否则取兜底值 */
export function useSiteOrigin(fallback: string) {
  return useSyncExternalStore(
    subscribeToNothing,
    () => window.location.origin,
    () => fallback.replace(/\/+$/, ""),
  );
}

// ------------------------------------------------------------------ 接入配置

export type McpClientKey = "claude-code" | "cursor" | "opencode" | "curl";

export const MCP_CLIENTS: Array<{ key: McpClientKey; label: string; note: string }> = [
  { key: "claude-code", label: "Claude Code", note: "存成项目根目录的 .mcp.json，或用下方的命令行添加" },
  { key: "cursor", label: "Cursor", note: "合并进 ~/.cursor/mcp.json" },
  { key: "opencode", label: "OpenCode", note: "合并进 opencode.json（全局或项目目录）" },
  { key: "curl", label: "cURL", note: "不经 MCP 客户端，直接调用：先拉取这枚令牌能用的工具列表" },
];

/** 拿不到明文时（存量令牌）配置里放的占位符 */
export const TOKEN_PLACEHOLDER = "<令牌明文>";

const MCP_ENDPOINT_PATH = "/api/mcp";
const EXTERNAL_WEBHOOK_PATH = "/api/webhooks/external-agents";

function prettyJson(value: unknown) {
  return JSON.stringify(value, null, 2);
}

/** 各客户端的接入配置，已带入站点地址与令牌 */
export function mcpConfigText(client: McpClientKey, endpoint: string, token: string): string {
  const headers = { Authorization: `Bearer ${token}` };
  switch (client) {
    case "claude-code":
      return prettyJson({ mcpServers: { agilecampus: { type: "http", url: endpoint, headers } } });
    case "cursor":
      return prettyJson({ mcpServers: { agilecampus: { url: endpoint, headers } } });
    case "opencode":
      return prettyJson({ mcp: { agilecampus: { type: "remote", url: endpoint, headers, enabled: true } } });
    case "curl":
      return [
        `curl -sS "${endpoint}" \\`,
        `  -H "Authorization: Bearer ${token}" \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -H "Accept: application/json, text/event-stream" \\`,
        `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
      ].join("\n");
  }
}

/** Claude Code 的命令行写法，与它的 JSON 配置等效 */
export function claudeCodeCommand(endpoint: string, token: string) {
  return `claude mcp add --transport http agilecampus ${endpoint} --header "Authorization: Bearer ${token}"`;
}

export function CopyButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button type="button" onClick={copy} className="ac-btn-ghost shrink-0">
      {copied ? "已复制" : label}
    </button>
  );
}

function CodeBlock({ text, label = "复制" }: { text: string; label?: string }) {
  return (
    <div className="space-y-1.5">
      <div className="rounded-field bg-sunken p-3">
        <pre className="ac-scroll-hidden overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-ink">
          {text}
        </pre>
      </div>
      <div className="flex justify-end">
        <CopyButton text={text} label={label} />
      </div>
    </div>
  );
}

/** 四个 Tab：Claude Code / Cursor / OpenCode / cURL，各给一份可直接粘贴的接入配置 */
export function McpConfigTabs({ endpoint, token }: { endpoint: string; token: string }) {
  const [client, setClient] = useState<McpClientKey>("claude-code");
  const current = MCP_CLIENTS.find((c) => c.key === client) ?? MCP_CLIENTS[0];

  return (
    <div className="space-y-2">
      <div role="tablist" aria-label="MCP 客户端" className="flex flex-wrap gap-2">
        {MCP_CLIENTS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={client === key}
            onClick={() => setClient(key)}
            className={`ac-badge cursor-pointer ${
              client === key ? "bg-primary-soft text-primary" : "bg-sunken text-ink-soft"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="text-xs leading-relaxed text-ink-faint">{current.note}</p>
      <CodeBlock text={mcpConfigText(client, endpoint, token)} label="复制配置" />
      {client === "claude-code" && (
        <div className="space-y-1.5">
          <p className="text-xs leading-relaxed text-ink-faint">或用命令行添加（与上面的 JSON 等效）：</p>
          <CodeBlock text={claudeCodeCommand(endpoint, token)} label="复制命令" />
        </div>
      )}
    </div>
  );
}

export function McpHub({ baseUrl, tools, labels, projects, tasks }: Props) {
  const origin = useSiteOrigin(baseUrl);
  const endpoint = `${origin}${MCP_ENDPOINT_PATH}`;
  const webhookEndpoint = `${origin}${EXTERNAL_WEBHOOK_PATH}`;

  return (
    <div className="space-y-6" data-tutorial="mcp-hub">
      <ConnectionCard endpoint={endpoint} />
      <ToolCatalog tools={tools} labels={labels} />
      <ExternalWebhookCard endpoint={webhookEndpoint} />
      <SandboxPanel projects={projects} tasks={tasks} />
    </div>
  );
}

function ConnectionCard({ endpoint }: { endpoint: string }) {
  return (
    <section className="ac-card space-y-4 p-5" data-tutorial="mcp-connection">
      <div className="space-y-1">
        <h3 className="font-display text-base font-semibold text-ink">MCP 接入</h3>
        <p className="text-sm text-ink-soft">
          支持 Streamable HTTP 的 MCP 客户端（Claude Code、Cursor、OpenCode 等）用个人访问令牌连接下面这个地址，
          即可把全平台动作当工具调用。挑一个客户端，复制配置，把令牌明文换进去。
        </p>
      </div>

      <div className="flex items-stretch gap-2">
        <code className="min-w-0 flex-1 overflow-x-auto rounded-field bg-sunken px-3 py-2 font-mono text-sm text-ink">
          {endpoint}
        </code>
        <CopyButton text={endpoint} />
      </div>

      <McpConfigTabs endpoint={endpoint} token={TOKEN_PLACEHOLDER} />

      <p className="text-xs leading-relaxed text-ink-faint">
        令牌的执行模式决定写工具的行为：「幽灵审阅」下写操作只生成待你拍板的提案，不直接落库；「直写」下才会立即生效。
        令牌的权限域决定它能调用哪些工具。两者都可以在上方令牌列表里随时调整。
      </p>
      <p className="text-xs leading-relaxed text-ink-faint">
        REST 端点 <code className="font-mono">/api/agent/*</code> 继续可用，但它不经幽灵审阅，写操作会立即生效；
        契约见项目文档 <code className="font-mono">docs/agent-api.md</code>。
      </p>
    </section>
  );
}

// ------------------------------------------------------------------ 工具目录

type CatalogFilter = "ghost" | "all" | "read" | "destructive";

const FILTERS: Array<{ key: CatalogFilter; label: string }> = [
  { key: "ghost", label: "可幽灵审阅" },
  { key: "all", label: "全部" },
  { key: "read", label: "只读" },
  { key: "destructive", label: "高危" },
];

const ACCESS_ORDER = { read: 0, write: 1, destructive: 2 } as const;

// 徽标：READ 直接执行；WRITE → 幽灵 转成待审提案；WRITE → 直写 无法转成提案，只有直写令牌才执行；
// DESTRUCTIVE 高危
type AccessBadge = { text: string; className: string; hint: string };

function accessBadge(tool: McpHubTool): AccessBadge {
  if (tool.access === "read") {
    return { text: "READ", className: "bg-low-soft text-low", hint: "只读：直接执行，不改任何数据" };
  }
  if (tool.access === "destructive") {
    return {
      text: "DESTRUCTIVE",
      className: "bg-high-soft text-high",
      hint: "高危：只有「直写」且勾选了「高危操作」权限域的令牌才会执行",
    };
  }
  return tool.ghostCapable
    ? {
        text: "WRITE → 幽灵",
        className: "bg-accent-soft text-accent",
        hint: "写入：幽灵审阅令牌下只生成待审提案，不落库",
      }
    : {
        text: "WRITE → 直写",
        className: "bg-medium-soft text-medium",
        hint: "写入：无法转成提案，只有「直写」令牌才会执行",
      };
}

const BADGE_LEGEND: Array<{ text: string; note: string }> = [
  { text: "READ", note: "只读，直接执行" },
  { text: "WRITE → 幽灵", note: "写入，幽灵审阅令牌下转成待审提案" },
  { text: "WRITE → 直写", note: "写入，仅直写令牌执行" },
  { text: "DESTRUCTIVE", note: "高危，仅直写且勾选高危权限域" },
];

function ToolCatalog({ tools, labels }: { tools: McpHubTool[]; labels: McpHubLabels }) {
  const [filter, setFilter] = useState<CatalogFilter>("ghost");
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tools
      .filter((tool) => {
        if (filter === "ghost" && !tool.ghostCapable) return false;
        if (filter === "read" && tool.access !== "read") return false;
        if (filter === "destructive" && tool.access !== "destructive") return false;
        if (q === "") return true;
        return (
          tool.toolName.toLowerCase().includes(q) ||
          tool.description.toLowerCase().includes(q) ||
          tool.params.some((param) => param.name.toLowerCase().includes(q))
        );
      })
      .sort(
        (a, b) =>
          Number(b.ghostCapable) - Number(a.ghostCapable) ||
          ACCESS_ORDER[a.access] - ACCESS_ORDER[b.access] ||
          a.toolName.localeCompare(b.toolName),
      );
  }, [tools, filter, query]);

  // 按业务域分组，保持首次出现的顺序
  const groups = useMemo(() => {
    const map = new Map<string, McpHubTool[]>();
    for (const tool of filtered) {
      const list = map.get(tool.domain) ?? [];
      list.push(tool);
      map.set(tool.domain, list);
    }
    return [...map.entries()];
  }, [filtered]);

  const counts = useMemo(
    () => ({
      read: tools.filter((t) => t.access === "read").length,
      ghost: tools.filter((t) => t.ghostCapable).length,
      destructive: tools.filter((t) => t.access === "destructive").length,
    }),
    [tools],
  );

  return (
    <section className="ac-card space-y-4 p-5" data-tutorial="mcp-tools">
      <div className="space-y-1">
        <h3 className="font-display text-base font-semibold text-ink">工具目录</h3>
        <p className="text-sm text-ink-soft">
          共 {tools.length} 个工具，由全平台动作自动生成：只读 {counts.read} 个、可转幽灵提案 {counts.ghost} 个、
          高危 {counts.destructive} 个。除工具外，网关还开放项目快照（resources/list）与内置工作流
          （prompts/list）两类只读内容。
        </p>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-faint">
          {BADGE_LEGEND.map(({ text, note }) => (
            <span key={text}>
              <span className="font-mono text-ink-soft">{text}</span> {note}
            </span>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-2">
          {FILTERS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              aria-pressed={filter === key}
              className={`ac-badge cursor-pointer ${
                filter === key ? "bg-primary-soft text-primary" : "bg-sunken text-ink-soft"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="按工具名、说明或参数名搜索"
          aria-label="搜索工具"
          className="ac-field lg:max-w-xs"
        />
      </div>

      {groups.length === 0 ? (
        <p className="py-6 text-center text-sm text-ink-soft">没有匹配的工具。</p>
      ) : (
        <div className="space-y-5">
          {groups.map(([domain, list]) => (
            <div key={domain} className="space-y-2">
              <h4 className="text-xs font-semibold tracking-wide text-ink-faint">
                {labels.domain[domain] ?? domain}
                <span className="ml-1.5 font-normal">· {list.length}</span>
              </h4>
              <ul className="space-y-1.5">
                {list.map((tool) => {
                  const badge = accessBadge(tool);
                  return (
                    <li key={tool.toolName} className="space-y-2 rounded-field bg-sunken px-3 py-2.5">
                      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                        <div className="min-w-0">
                          <code className="font-mono text-xs font-semibold text-ink">{tool.toolName}</code>
                          <p className="mt-0.5 text-sm text-ink-soft">{tool.description}</p>
                        </div>
                        <div className="flex shrink-0 flex-wrap gap-1.5">
                          <span title={badge.hint} className={`ac-badge ${badge.className}`}>
                            {badge.text}
                          </span>
                          <span className="ac-badge bg-surface text-ink-faint">
                            {labels.scope[tool.scope] ?? tool.scope}
                          </span>
                        </div>
                      </div>

                      {tool.params.length > 0 && (
                        <details>
                          <summary className="cursor-pointer select-none text-xs font-medium text-ink-faint transition-colors hover:text-ink [&::marker]:text-ink-faint">
                            参数（{tool.params.length}）
                          </summary>
                          <dl className="mt-2 grid gap-x-4 gap-y-1.5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]">
                            {tool.params.map((param) => (
                              <Fragment key={param.name}>
                                <dt className="overflow-x-auto whitespace-nowrap font-mono text-xs text-ink">
                                  {param.name}
                                  {!param.required && <span className="font-sans text-ink-faint">（可选）</span>}
                                </dt>
                                <dd className="min-w-0 text-xs leading-relaxed text-ink-soft">
                                  <span className="font-mono text-ink-faint">{param.type}</span>
                                  {param.description ? ` · ${param.description}` : ""}
                                </dd>
                              </Fragment>
                            ))}
                          </dl>
                        </details>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ 幽灵模式现场试跑

const PATCH_FIELD_TEXT: Record<string, string> = {
  title: "标题",
  description: "描述",
  status: "状态",
  priority: "优先级",
  startDate: "起始日",
  dueDate: "截止日",
  assigneeId: "负责人",
  milestoneId: "里程碑",
  completionNote: "完成说明",
};

function operationText(op: ProposalOperation): string {
  switch (op.kind) {
    case "create_task":
    case "create_subtask":
      return `新建「${op.title}」`;
    case "update_task":
      return `修改「${op.taskTitle}」：${Object.keys(op.patch)
        .map((key) => PATCH_FIELD_TEXT[key] ?? key)
        .join("、")}`;
    case "edit_links":
      return `调整「${op.predecessorTitle ?? "任务"}」的依赖`;
    case "end_resource":
      return `结束占用「${op.resourceName}」`;
    case "upload_attachment":
      return `上传附件「${op.filename}」`;
    case "create_skill_draft":
      return `沉淀技能「${op.name}」`;
  }
}

// 现场试跑只开放能转幽灵提案的写工具：试跑的意义就是看「它会变成一张什么样的提案卡」
const SANDBOX_TOOLS = [
  { action: "task.create", label: "新建任务", hint: "请求新建一条任务，拍板落库后才出现在看板上。" },
  { action: "task.update", label: "修改任务", hint: "请求修改任务的截止日或优先级。" },
  { action: "task.complete", label: "标记完成", hint: "请求把任务标记为完成并附上完成说明。" },
  {
    action: "team.resource.end",
    label: "结束资源占用",
    hint: "请求结束一条进行中的算力占用（需为登记人或团队管理员）。",
  },
] as const;

type SandboxTool = (typeof SANDBOX_TOOLS)[number]["action"];
type SandboxForm = {
  projectId: string;
  title: string;
  dueDate: string;
  priority: string;
  taskId: string;
  completionNote: string;
  usageId: string;
  reason: string;
};

const EMPTY_FORM: SandboxForm = {
  projectId: "",
  title: "",
  dueDate: "",
  priority: "",
  taskId: "",
  completionNote: "",
  usageId: "",
  reason: "",
};

const CHECK_BADGE: Record<GuardrailCheckItem["status"], { text: string; className: string }> = {
  pass: { text: "通过", className: "bg-done/12 text-done" },
  warn: { text: "注意", className: "bg-medium-soft text-medium" },
  fail: { text: "未过", className: "bg-high-soft text-high" },
};

function compact(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

// 返回字符串表示表单还没填完（内容即提示语），否则给出工具入参
function buildArgs(tool: SandboxTool, form: SandboxForm): Record<string, unknown> | string {
  switch (tool) {
    case "task.create": {
      if (!form.projectId) return "请选择项目";
      if (!form.title.trim()) return "请填写任务标题";
      return compact({
        projectId: form.projectId,
        title: form.title.trim(),
        dueDate: form.dueDate || undefined,
        priority: form.priority || undefined,
      });
    }
    case "task.update": {
      if (!form.taskId) return "请选择任务";
      if (!form.dueDate && !form.priority) return "至少改一项：截止日或优先级";
      return compact({ taskId: form.taskId, dueDate: form.dueDate || undefined, priority: form.priority || undefined });
    }
    case "task.complete": {
      if (!form.taskId) return "请选择任务";
      if (!form.completionNote.trim()) return "请填写完成说明";
      return { taskId: form.taskId, completionNote: form.completionNote.trim() };
    }
    case "team.resource.end": {
      if (!form.usageId.trim()) return "请填写占用记录 ID";
      return { usageId: form.usageId.trim() };
    }
  }
}

type SandboxResult =
  | { status: "idle" }
  | { status: "running" }
  | { status: "proposal"; proposal: ProposalView }
  | { status: "error"; message: string };

function SandboxPanel({ projects, tasks }: { projects: ProjectOption[]; tasks: TaskOption[] }) {
  const [tool, setTool] = useState<SandboxTool>("task.create");
  const [form, setForm] = useState<SandboxForm>({ ...EMPTY_FORM, projectId: projects[0]?.id ?? "" });
  const [result, setResult] = useState<SandboxResult>({ status: "idle" });
  const current = SANDBOX_TOOLS.find((t) => t.action === tool)!;

  function update<K extends keyof SandboxForm>(key: K, value: SandboxForm[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function run() {
    const args = buildArgs(tool, form);
    if (typeof args === "string") {
      setResult({ status: "error", message: args });
      return;
    }
    setResult({ status: "running" });
    try {
      const res = await fetch("/api/mcp/sandbox", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: tool.replace(/\./g, "__"),
          arguments: args,
          ...(form.reason.trim() ? { _meta: { reason: form.reason.trim() } } : {}),
        }),
      });
      const body = (await res.json()) as { proposal?: ProposalView | null; error?: string };
      if (!res.ok) setResult({ status: "error", message: body.error ?? "试跑失败，请重试" });
      else if (body.proposal) setResult({ status: "proposal", proposal: body.proposal });
      else setResult({ status: "error", message: "这次试跑没有生成提案" });
    } catch {
      setResult({ status: "error", message: "网络异常，请重试" });
    }
  }

  const needsProject = tool === "task.create";
  const needsTask = tool === "task.update" || tool === "task.complete";

  return (
    <section className="ac-card space-y-4 p-5" data-tutorial="mcp-sandbox">
      <div className="space-y-1">
        <h3 className="font-display text-base font-semibold text-ink">幽灵模式现场试跑</h3>
        <p className="text-sm text-ink-soft">
          以你的身份、强制按幽灵审阅试一次工具调用，看它会变成一张什么样的待拍板提案。
          试跑不动任何业务数据，只会真实留下一条提案，等待在看板幽灵卡或群聊确认卡上拍板。
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="space-y-3">
          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-ink">试跑工具</span>
            <select
              value={tool}
              onChange={(e) => {
                setTool(e.target.value as SandboxTool);
                setResult({ status: "idle" });
              }}
              className="ac-field"
            >
              {SANDBOX_TOOLS.map((t) => (
                <option key={t.action} value={t.action}>
                  {t.label}（{t.action.replace(/\./g, "__")}）
                </option>
              ))}
            </select>
          </label>
          <p className="text-xs leading-relaxed text-ink-faint">{current.hint}</p>

          {needsProject && (
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-ink">目标项目</span>
              <select value={form.projectId} onChange={(e) => update("projectId", e.target.value)} className="ac-field">
                {projects.length === 0 && <option value="">（你还没有项目）</option>}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {needsProject && (
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-ink">任务标题</span>
              <input
                value={form.title}
                onChange={(e) => update("title", e.target.value)}
                placeholder="如：撰写调研问卷"
                maxLength={200}
                className="ac-field"
              />
            </label>
          )}

          {needsTask && (
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-ink">目标任务</span>
              <select value={form.taskId} onChange={(e) => update("taskId", e.target.value)} className="ac-field">
                <option value="">（选择一个分配给你的任务）</option>
                {tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title} · {t.projectName}
                  </option>
                ))}
              </select>
            </label>
          )}
          {tool === "task.complete" && (
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-ink">完成说明</span>
              <textarea
                value={form.completionNote}
                onChange={(e) => update("completionNote", e.target.value)}
                placeholder="如：已完成 12 份问卷，报告已归档"
                rows={3}
                maxLength={20000}
                className="ac-field resize-y"
              />
            </label>
          )}
          {tool === "team.resource.end" && (
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-ink">占用记录 ID</span>
              <input
                value={form.usageId}
                onChange={(e) => update("usageId", e.target.value)}
                placeholder="在「团队 → 资源占用」里查看"
                className="ac-field font-mono"
              />
            </label>
          )}

          {(tool === "task.create" || tool === "task.update") && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="text-sm font-medium text-ink">截止日</span>
                <input
                  type="date"
                  value={form.dueDate}
                  onChange={(e) => update("dueDate", e.target.value)}
                  className="ac-field"
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-medium text-ink">优先级</span>
                <select value={form.priority} onChange={(e) => update("priority", e.target.value)} className="ac-field">
                  <option value="">（不改）</option>
                  <option value="low">低</option>
                  <option value="medium">中</option>
                  <option value="high">高</option>
                </select>
              </label>
            </div>
          )}

          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-ink">
              一句话动机 <span className="font-normal text-ink-faint">（可选，展示给拍板的人）</span>
            </span>
            <input
              value={form.reason}
              onChange={(e) => update("reason", e.target.value)}
              placeholder="如：实验指标已达标"
              maxLength={500}
              className="ac-field"
            />
          </label>

          <button
            type="button"
            onClick={run}
            disabled={result.status === "running"}
            className="ac-btn w-full"
          >
            {result.status === "running" ? "试跑中…" : "现场试跑"}
          </button>
        </div>

        <div className="min-w-0">
          {result.status === "error" && (
            <p className="rounded-field bg-high-soft px-4 py-3 text-sm text-high">{result.message}</p>
          )}
          {result.status === "proposal" && <ProposalCard proposal={result.proposal} />}
          {(result.status === "idle" || result.status === "running") && (
            <div className="flex h-full min-h-48 items-center justify-center rounded-field bg-sunken px-4 py-8 text-center text-sm text-ink-faint">
              {result.status === "running" ? "正在生成提案…" : "填好左侧表单后点「现场试跑」，提案会显示在这里。"}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

const PROPOSAL_STATUS_TEXT: Record<ProposalView["status"], string> = {
  pending: "待审",
  committed: "已落库",
  rejected: "已拒绝",
  rolled_back: "已回滚",
  expired: "已过期",
};

function ProposalCard({ proposal }: { proposal: ProposalView }) {
  return (
    <div className="space-y-4 rounded-field bg-accent-soft p-4">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="ac-badge bg-accent/15 text-accent">{PROPOSAL_STATUS_TEXT[proposal.status]}</span>
          <span className="font-medium text-ink">{proposal.title}</span>
        </div>
        <p className="text-xs text-ink-faint">
          来源：{proposal.agentLabel} · 触发：{proposal.triggerEvent}
        </p>
      </div>

      {proposal.reasoning && <p className="text-sm leading-relaxed text-ink">{proposal.reasoning}</p>}

      <div className="space-y-1.5">
        <p className="text-sm font-medium text-ink">
          护栏：<span className="text-accent">{proposal.guardrailReport.scoreText}</span>
        </p>
        <ul className="space-y-1">
          {proposal.guardrailReport.checks.map((check) => (
            <li key={check.key} className="flex items-start gap-2 text-xs leading-relaxed text-ink-soft">
              <span className={`ac-badge shrink-0 ${CHECK_BADGE[check.status].className}`}>
                {CHECK_BADGE[check.status].text}
              </span>
              <span>
                {check.label}：{check.detail}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-1.5">
        <p className="text-sm font-medium text-ink">将执行的操作</p>
        <ul className="space-y-1">
          {proposal.operations.map((op, index) => (
            <li key={index} className="text-sm leading-relaxed text-ink-soft">
              · {operationText(op)}
            </li>
          ))}
        </ul>
      </div>

      <p className="text-xs leading-relaxed text-ink-faint">
        提案 ID：<code className="font-mono">{proposal.id}</code>。尚未写入任何业务数据，需在看板幽灵卡或群聊确认卡上拍板后才会生效。
      </p>
      <a href={`/projects/${proposal.projectId}`} className="ac-btn">
        去项目看板拍板
      </a>
    </div>
  );
}

// ------------------------------------------------------------------ 外部自治 Bot 双向 Webhook

type WebhookSnippetTab = "curl" | "payload";

const EXTERNAL_BOT_VENDORS: Array<{ id: string; label: string }> = [
  { id: "grok_bot", label: "Grok Bot" },
  { id: "openai_dots", label: "OpenAI Dots" },
  { id: "meta_muse", label: "Meta Muse" },
];

function webhookPayloadSample() {
  return prettyJson({
    action: "propose",
    provider: "grok_bot",
    projectId: "<项目 UUID>",
    title: "补充核心接口压测与降级预案",
    reasoning: "外部自治 Bot 巡检发现关键链路缺少压测基线，建议新增待审任务。",
    operations: [
      {
        kind: "create_task",
        title: "编写核心链路压测脚本并记录基线",
        priority: "high",
        dueDate: "2026-12-20",
      },
    ],
  });
}

function webhookCurlSample(endpoint: string) {
  const compactPayload = JSON.stringify({
    action: "propose",
    provider: "grok_bot",
    projectId: "<PROJECT_UUID>",
    title: "补充核心接口压测与降级预案",
    reasoning: "外部自治 Bot 巡检建议新增待审任务。",
    operations: [
      {
        kind: "create_task",
        title: "编写核心链路压测脚本并记录基线",
        priority: "high",
        dueDate: "2026-12-20",
      },
    ],
  });
  return [
    `curl -sS -X POST "${endpoint}" \\`,
    `  -H "Authorization: Bearer ${TOKEN_PLACEHOLDER}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${compactPayload}'`,
  ].join("\n");
}

function ExternalWebhookCard({ endpoint }: { endpoint: string }) {
  const [snippetTab, setSnippetTab] = useState<WebhookSnippetTab>("curl");
  const curlText = useMemo(() => webhookCurlSample(endpoint), [endpoint]);
  const payloadText = useMemo(() => webhookPayloadSample(), []);

  return (
    <section className="ac-card p-5" data-tutorial="external-webhook">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-start justify-between gap-3 select-none [&::-webkit-details-marker]:hidden">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0 text-primary"
              >
                <path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" />
                <path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06" />
                <path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8" />
              </svg>
              <h3 className="font-display text-base font-semibold text-ink">
                外部自治 Bot 双向 Webhook
              </h3>
              <span className="ac-badge bg-primary-soft text-primary">只读协议</span>
            </div>
            <p className="text-sm text-ink-soft">
              兼容外部全天候自治智能体入站提交提案（经 6 维防幻觉护栏入幽灵看板）与审批回调，并支持出站推送提案生命周期事件。
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {EXTERNAL_BOT_VENDORS.map((vendor) => (
                <span
                  key={vendor.id}
                  className="ac-badge inline-flex items-center gap-1.5 bg-sunken text-ink-soft"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    className="h-3 w-3 shrink-0 text-primary"
                  >
                    <circle cx="8" cy="8" r="5.5" />
                    <circle cx="8" cy="8" r="1.5" />
                  </svg>
                  {vendor.label}
                </span>
              ))}
            </div>
          </div>

          <span className="inline-flex shrink-0 items-center gap-1 pt-0.5 text-xs font-medium text-ink-faint transition-colors group-hover:text-ink">
            <span className="group-open:hidden">展开接入说明</span>
            <span className="hidden group-open:inline">收起</span>
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-4 w-4 transition-transform duration-200 group-open:rotate-180"
            >
              <path d="m6 8 4 4 4-4" />
            </svg>
          </span>
        </summary>

        <div className="mt-4 space-y-4 border-t border-line pt-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink-soft">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-3.5 w-3.5 text-primary"
              >
                <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
              </svg>
              <span>入站 Endpoint（GET 查看自描述协议 · POST 提交提案 / 审批回调）</span>
            </div>
            <div className="flex items-stretch gap-2">
              <code className="min-w-0 flex-1 overflow-x-auto rounded-field bg-sunken px-3 py-2 font-mono text-sm text-ink">
                {endpoint}
              </code>
              <CopyButton text={endpoint} />
            </div>
          </div>

          <div className="space-y-2">
            <div role="tablist" aria-label="Webhook 调用示例" className="flex flex-wrap gap-2">
              <button
                type="button"
                role="tab"
                aria-selected={snippetTab === "curl"}
                onClick={() => setSnippetTab("curl")}
                className={`ac-badge cursor-pointer ${
                  snippetTab === "curl"
                    ? "bg-primary-soft text-primary"
                    : "bg-sunken text-ink-soft"
                }`}
              >
                cURL 示例
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={snippetTab === "payload"}
                onClick={() => setSnippetTab("payload")}
                className={`ac-badge cursor-pointer ${
                  snippetTab === "payload"
                    ? "bg-primary-soft text-primary"
                    : "bg-sunken text-ink-soft"
                }`}
              >
                JSON Payload
              </button>
            </div>
            <CodeBlock
              text={snippetTab === "curl" ? curlText : payloadText}
              label={snippetTab === "curl" ? "复制 cURL" : "复制 JSON"}
            />
          </div>

          <div className="space-y-2 rounded-field bg-sunken p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-3.5 w-3.5 text-primary"
              >
                <path d="M5 12h14" />
                <path d="m12 5 7 7-7 7" />
              </svg>
              <span>出站事件推送（环境变量）</span>
            </div>
            <dl className="grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
              <dt className="font-mono text-ink">EXTERNAL_AGENT_WEBHOOK_URL</dt>
              <dd className="text-ink-soft">
                可选。配置后，在提案创建（<code className="font-mono">proposal.created</code>）与决策完成（
                <code className="font-mono">proposal.decided</code>）时异步推送事件（3 秒超时，异常静默不阻断主流程）。
              </dd>
              <dt className="font-mono text-ink">EXTERNAL_AGENT_WEBHOOK_SECRET</dt>
              <dd className="text-ink-soft">
                可选。配置后出站请求自动附带 HMAC-SHA256 签名头{" "}
                <code className="font-mono">X-AgileCampus-Signature</code>，入站携带该请求头时同步验签。
              </dd>
            </dl>
            <p className="text-xs text-ink-faint">
              出站标准头：<code className="font-mono">X-AgileCampus-Event</code>、
              <code className="font-mono">X-AgileCampus-Timestamp</code>、
              <code className="font-mono">X-AgileCampus-Signature</code>。
            </p>
          </div>
        </div>
      </details>
    </section>
  );
}
