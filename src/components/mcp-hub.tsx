"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import type {
  GuardrailCheckItem,
  ProposalOperation,
  ProposalView,
  TokenScope,
} from "@/lib/proposals/types";

/**
 * 设置页的「开放控制台」：MCP 接入信息、全平台工具目录、幽灵试跑沙盒。
 *
 * 只做展示与交互，不碰服务端模块——工具目录、标签文案都由页面（服务端组件）以纯数据传入，
 * 免得把 platform-actions 连带的数据库代码打进浏览器包。
 * 样式只用语义令牌与 .ac-* 共享类，Soft UI 与暗夜玻璃两套主题自动各归各的样子。
 */

export type McpHubTool = {
  toolName: string;
  action: string;
  description: string;
  access: "read" | "write" | "destructive";
  domain: string;
  ghostCapable: boolean;
  scope: TokenScope;
};

export type McpHubLabels = {
  access: Record<string, string>;
  domain: Record<string, string>;
  scope: Record<TokenScope, string>;
};

type ProjectOption = { id: string; name: string };
type TaskOption = { id: string; title: string; projectName: string };

type Props = {
  /** 站点对外地址（AGILECAMPUS_URL）；为空时在浏览器里取当前 origin */
  baseUrl: string;
  tools: McpHubTool[];
  labels: McpHubLabels;
  projects: ProjectOption[];
  /** 分配给我的顶层任务，供沙盒挑选 */
  tasks: TaskOption[];
};

const ACCESS_ORDER = { read: 0, write: 1, destructive: 2 } as const;
const ACCESS_BADGE = {
  read: "bg-low-soft text-low",
  write: "bg-medium-soft text-medium",
  destructive: "bg-high-soft text-high",
} as const;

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

// 沙盒只开放能转幽灵提案的四个写工具：试跑的意义就是看「它会变成一张什么样的提案卡」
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

const CHECK_MARK: Record<GuardrailCheckItem["status"], { mark: string; className: string }> = {
  pass: { mark: "✓", className: "text-done" },
  warn: { mark: "!", className: "text-medium" },
  fail: { mark: "✕", className: "text-high" },
};

// 浏览器地址属于「外部可变值」：用 useSyncExternalStore 读，服务端渲染给空串，
// 水合后 React 自己换成浏览器值——既不用在 effect 里 setState，也不会报水合不一致。
const subscribeToNothing = () => () => {};
const readBrowserOrigin = () => window.location.origin;
const readServerOrigin = () => "";

export function McpHub({ baseUrl, tools, labels, projects, tasks }: Props) {
  const browserOrigin = useSyncExternalStore(subscribeToNothing, readBrowserOrigin, readServerOrigin);
  // 站点对外地址优先取环境变量（AGILECAMPUS_URL），没配时才用当前页面的 origin
  const endpoint = `${baseUrl || browserOrigin}/api/mcp`;

  return (
    <div className="space-y-6">
      <ConnectionCard endpoint={endpoint} />
      <ToolCatalog tools={tools} labels={labels} />
      <SandboxPanel projects={projects} tasks={tasks} />
    </div>
  );
}

// ------------------------------------------------------------------ 接入信息

function CopyButton({ text, label = "复制" }: { text: string; label?: string }) {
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
      {copied ? "已复制 ✓" : label}
    </button>
  );
}

const CLAUDE_CODE_SNIPPET = (endpoint: string) =>
  `claude mcp add --transport http agilecampus ${endpoint} --header "Authorization: Bearer <令牌明文>"`;

const GENERIC_SNIPPET = (endpoint: string) =>
  JSON.stringify(
    {
      mcpServers: {
        agilecampus: { url: endpoint, headers: { Authorization: "Bearer <令牌明文>" } },
      },
    },
    null,
    2,
  );

function ConnectionCard({ endpoint }: { endpoint: string }) {
  const [client, setClient] = useState<"claude-code" | "generic">("claude-code");
  const snippet = client === "claude-code" ? CLAUDE_CODE_SNIPPET(endpoint) : GENERIC_SNIPPET(endpoint);

  return (
    <section className="ac-card space-y-4 p-5">
      <div className="space-y-1">
        <h3 className="font-display text-base font-semibold text-ink">MCP 接入</h3>
        <p className="text-sm text-ink-soft">
          支持 Streamable HTTP 的 MCP 客户端（Claude Code、Cursor、Cline 等）用个人访问令牌连接下面这个地址，
          即可把全平台动作当工具调用。
        </p>
      </div>

      <div className="flex items-stretch gap-2">
        <code className="min-w-0 flex-1 overflow-x-auto rounded-field bg-sunken px-3 py-2 font-mono text-sm text-ink">
          {endpoint}
        </code>
        <CopyButton text={endpoint} />
      </div>

      <div className="flex flex-wrap gap-2">
        {(
          [
            ["claude-code", "Claude Code"],
            ["generic", "Cursor / 通用 JSON"],
          ] as const
        ).map(([key, text]) => (
          <button
            key={key}
            type="button"
            onClick={() => setClient(key)}
            className={`ac-badge cursor-pointer ${
              client === key ? "bg-primary-soft text-primary" : "bg-sunken text-ink-soft"
            }`}
          >
            {text}
          </button>
        ))}
      </div>

      <div className="rounded-field bg-sunken p-3">
        <pre className="ac-scroll-hidden overflow-x-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-ink">
          {snippet}
        </pre>
      </div>
      <div className="flex justify-end">
        <CopyButton text={snippet} label="复制配置" />
      </div>

      <p className="text-xs leading-relaxed text-ink-faint">
        令牌的执行模式决定写工具的行为：「幽灵审阅」下写操作只生成待你拍板的提案，不直接落库；「直接写入」下才会立即生效。
        令牌的权限域决定它能调用哪些工具。两者都可以在上方令牌列表里随时调整。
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
        return q === "" || tool.toolName.toLowerCase().includes(q) || tool.description.toLowerCase().includes(q);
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
    <section className="ac-card space-y-4 p-5">
      <div className="space-y-1">
        <h3 className="font-display text-base font-semibold text-ink">工具目录</h3>
        <p className="text-sm text-ink-soft">
          共 {tools.length} 个工具，由全平台动作自动生成：只读 {counts.read} 个、可转幽灵提案 {counts.ghost} 个、
          高危 {counts.destructive} 个。
        </p>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-2">
          {FILTERS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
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
          placeholder="按工具名或说明搜索"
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
                {list.map((tool) => (
                  <li
                    key={tool.toolName}
                    className="flex flex-col gap-1.5 rounded-field bg-sunken px-3 py-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3"
                  >
                    <div className="min-w-0">
                      <code className="font-mono text-xs font-semibold text-ink">{tool.toolName}</code>
                      <p className="mt-0.5 text-sm text-ink-soft">{tool.description}</p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-1.5">
                      {tool.ghostCapable && (
                        <span className="ac-badge bg-accent-soft text-accent">可幽灵审阅</span>
                      )}
                      <span className={`ac-badge ${ACCESS_BADGE[tool.access]}`}>
                        {labels.access[tool.access] ?? tool.access}
                      </span>
                      <span className="ac-badge bg-surface text-ink-faint">
                        {labels.scope[tool.scope] ?? tool.scope}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ 幽灵试跑沙盒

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
    <section className="ac-card space-y-4 p-5">
      <div className="space-y-1">
        <h3 className="font-display text-base font-semibold text-ink">幽灵试跑沙盒</h3>
        <p className="text-sm text-ink-soft">
          以你的身份试一次工具调用，看它会变成一张什么样的待拍板提案。试跑不动任何业务数据，只会真实留下一条提案，
          不想要的话在项目看板的幽灵卡上拒绝即可。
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
            {result.status === "running" ? "试跑中…" : "开始试跑"}
          </button>
        </div>

        <div className="min-w-0">
          {result.status === "error" && (
            <p className="rounded-field bg-high-soft px-4 py-3 text-sm text-high">{result.message}</p>
          )}
          {result.status === "proposal" && <ProposalCard proposal={result.proposal} />}
          {(result.status === "idle" || result.status === "running") && (
            <div className="flex h-full min-h-48 items-center justify-center rounded-field bg-sunken px-4 py-8 text-center text-sm text-ink-faint">
              {result.status === "running" ? "正在生成提案…" : "填好左侧表单后点「开始试跑」，提案会显示在这里。"}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function ProposalCard({ proposal }: { proposal: ProposalView }) {
  return (
    <div className="space-y-4 rounded-field bg-accent-soft p-4">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="ac-badge bg-accent/15 text-accent">待拍板</span>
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
              <span className={`w-3 shrink-0 font-semibold ${CHECK_MARK[check.status].className}`}>
                {CHECK_MARK[check.status].mark}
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
