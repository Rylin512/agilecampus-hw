import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { listApiTokens } from "@/lib/api-token";
import { getAiHistoryLimit } from "@/lib/agent/memory";
import { countPersonalConversations } from "@/lib/agent/conversation";
import { listMyPersonalContext } from "@/lib/personal-context";
import { formatDateTime } from "@/lib/time";
import { resolveUserTimeZone } from "@/lib/time-pref";
import { listMyProjects } from "@/lib/project";
import { listMyTasks } from "@/lib/task";
import { ACCESS_LABELS, DOMAIN_LABELS, SCOPE_LABELS, listCatalog } from "@/lib/mcp/catalog";
import { DEFAULT_TOKEN_SCOPES, TOKEN_SCOPES } from "@/lib/proposals/types";
import { AgentHistorySetting } from "@/components/agent-history-setting";
import { AssistantHistoryReset } from "@/components/assistant-history-reset";
import { PersonalContextCard } from "@/components/personal-context-card";
import { AssistantMemoryTransfer } from "@/components/assistant-memory-transfer";
import { SkillManager, type UserSkillRow } from "@/components/skill-manager";
import { BUILTIN_SKILLS } from "@/lib/agent/skill-builtins";
import { listMySkills } from "@/lib/skill";
import { McpHub, type McpHubTool } from "@/components/mcp-hub";
import { TokenManager, type TokenRow } from "./token-manager";

// 「AI配置」页装两类东西：右侧助手的设置（记忆条数 + 个人上下文）与个人访问令牌。
// 助手设置原先藏在工作台助手卡片右上角的「设置」里，2026-10 助手改成右侧常驻面板后并入本页。
// 时区与飞书绑定在顶栏「设置」菜单的小窗里；令牌原先是独立的 /settings/tokens，
// 也已并入本页（老路由留作跳转）。飞书 OAuth 绑定完成后仍回跳本页（?feishu=...）。
// 2026-12 起令牌带治理策略（执行模式 + 权限域），页面下方多了一块「开放控制台」。
const FEISHU_NOTICE: Record<string, { text: string; ok: boolean }> = {
  bound: { text: "飞书绑定成功。", ok: true },
  state_error: { text: "绑定校验失败，请重试。", ok: false },
  conflict: { text: "该飞书账号已绑定其他用户。", ok: false },
  error: { text: "绑定失败，请稍后重试。", ok: false },
};

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ feishu?: string }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");

  const { feishu } = await searchParams;
  const notice = feishu ? FEISHU_NOTICE[feishu] : null;

  // 令牌列表的时间按**用户自己的**时区显示
  const tz = await resolveUserTimeZone(session.user.id);

  const [
    rawTokens,
    contextItems,
    historyLimit,
    conversationCount,
    skillRows,
    myProjects,
    myTasks,
  ] = await Promise.all([
    listApiTokens(session.user.id),
    listMyPersonalContext(session.user.id),
    getAiHistoryLimit(session.user.id),
    countPersonalConversations(session.user.id),
    listMySkills(session.user.id),
    listMyProjects(session.user.id),
    listMyTasks(session.user.id),
  ]);

  const skills: UserSkillRow[] = skillRows.map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    instructions: s.instructions,
    source: s.source,
    origin: s.origin,
    enabled: s.enabled,
  }));

  const tokens: TokenRow[] = rawTokens.map((t) => ({
    id: t.id,
    name: t.name,
    createdAtLabel: formatDateTime(tz, t.createdAt),
    lastUsedLabel: t.lastUsedAt ? formatDateTime(tz, t.lastUsedAt) : null,
    revoked: t.revokedAt !== null,
    executionMode: t.executionMode,
    scopes: t.scopes,
  }));

  // 工具目录由平台动作注册表自动生成；只把纯数据交给客户端组件，不把服务端模块带进浏览器包
  const tools: McpHubTool[] = listCatalog().map((entry) => ({
    toolName: entry.toolName,
    action: entry.action,
    description: entry.description,
    access: entry.meta.access,
    domain: entry.meta.domain,
    ghostCapable: entry.meta.ghostCapable,
    scope: entry.scope,
  }));

  return (
    <main className="mx-auto max-w-5xl space-y-8 py-5 sm:py-8">
      <header className="space-y-1">
        <h1 className="font-display text-2xl font-semibold text-ink">AI配置</h1>
        <p className="text-sm text-ink-soft">
          右侧 AI 助手的记忆与个人背景，以及供外部智能体使用的个人访问令牌与 MCP 开放控制台。
        </p>
      </header>

      {notice && (
        <p
          className={`rounded-field border px-3 py-2 text-sm ${
            notice.ok ? "border-done/30 bg-done/10 text-done" : "border-high/30 bg-high/10 text-high"
          }`}
        >
          {notice.text}
        </p>
      )}

      <section className="space-y-4">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-semibold text-ink">AI 助手</h2>
          <p className="text-sm text-ink-soft">
            右侧面板的助手每一轮看多少上文，以及它了解你的哪些背景。
          </p>
        </div>

        <div className="ac-card space-y-4 p-5">
          <AgentHistorySetting limit={historyLimit} />
          <div className="border-t border-line pt-3">
            <PersonalContextCard items={contextItems} />
          </div>
          <div className="border-t border-line pt-3">
            <AssistantMemoryTransfer
              contextCount={contextItems.length}
              conversationCount={conversationCount}
            />
          </div>
          <div className="border-t border-line pt-3">
            <AssistantHistoryReset conversationCount={conversationCount} />
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-semibold text-ink">技能</h2>
          <p className="text-sm text-ink-soft">
            让助手学会你的固定做法：内置几种常用工作流，也可以导入或手写自己的技能。
          </p>
        </div>

        <div className="ac-card p-5">
          <SkillManager
            builtin={BUILTIN_SKILLS.map((s) => ({
              name: s.name,
              description: s.description,
            }))}
            skills={skills}
          />
        </div>
      </section>

      <section className="space-y-4">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-semibold text-ink">个人访问令牌</h2>
          <p className="text-sm text-ink-soft">
            令牌让 Claude Code 等外部程序以你的身份访问 AgileCampus。新令牌默认是幽灵审阅：写操作只生成待你拍板的提案，
            不直接落库。越权操作一律被拒绝，泄露即撤销。
          </p>
        </div>

        <TokenManager
          tokens={tokens}
          scopeLabels={TOKEN_SCOPES.map((value) => ({ value, label: SCOPE_LABELS[value] }))}
          defaultScopes={[...DEFAULT_TOKEN_SCOPES]}
        />

        <section className="ac-card space-y-3 p-5">
          <h3 className="font-display text-base font-semibold text-ink">
            如何在 Claude Code 中使用
          </h3>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-ink-soft">
            <li>在上方生成令牌，复制明文（只显一次）。</li>
            <li>
              推荐用 MCP 接入：按下方「开放控制台」里的配置把令牌与本站地址交给 Claude Code，全平台动作就成了它的工具，
              写操作受令牌的执行模式与权限域约束。
            </li>
            <li>
              REST 端点{" "}
              <code className="rounded bg-sunken px-1 py-0.5 font-mono text-xs">/api/agent/*</code>{" "}
              继续可用（把令牌与本站地址配成{" "}
              <code className="rounded bg-sunken px-1 py-0.5 font-mono text-xs">AGILECAMPUS_TOKEN</code>{" "}
              与{" "}
              <code className="ml-1 rounded bg-sunken px-1 py-0.5 font-mono text-xs">
                AGILECAMPUS_URL
              </code>
              ）。注意它不经幽灵审阅，写操作会立即生效。契约见项目文档{" "}
              <code className="ml-1 rounded bg-sunken px-1 py-0.5 font-mono text-xs">
                docs/agent-api.md
              </code>
              。
            </li>
          </ol>
        </section>
      </section>

      <section className="space-y-4">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-semibold text-ink">开放控制台</h2>
          <p className="text-sm text-ink-soft">
            把全平台动作以标准 MCP 工具开放给 Claude Code、Cursor 等外部智能体：写操作默认只变成一张待你拍板的幽灵提案，
            先看清楚它要做什么，再决定落不落库。
          </p>
        </div>

        <McpHub
          baseUrl={process.env.AGILECAMPUS_URL ?? ""}
          tools={tools}
          labels={{ access: ACCESS_LABELS, domain: DOMAIN_LABELS, scope: SCOPE_LABELS }}
          projects={myProjects
            .filter((p) => p.status === "active")
            .map((p) => ({ id: p.id, name: p.name }))}
          tasks={myTasks.map((t) => ({ id: t.id, title: t.title, projectName: t.projectName }))}
        />
      </section>
    </main>
  );
}
