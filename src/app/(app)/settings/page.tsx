import Link from "next/link";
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
import { DOMAIN_LABELS, SCOPE_LABELS, listCatalog, toolParamsOf } from "@/lib/mcp/catalog";
import { DEFAULT_TOKEN_SCOPES, TOKEN_SCOPES } from "@/lib/proposals/types";
import { AgentHistorySetting } from "@/components/agent-history-setting";
import { AssistantHistoryReset } from "@/components/assistant-history-reset";
import { PersonalContextCard } from "@/components/personal-context-card";
import { AssistantMemoryTransfer } from "@/components/assistant-memory-transfer";
import { SkillManager, type UserSkillRow } from "@/components/skill-manager";
import { BUILTIN_SKILLS } from "@/lib/agent/skill-builtins";
import { listMySkills } from "@/lib/skill";
import { McpHub, type McpHubTool } from "@/components/mcp-hub";
import { WebhookSubscriptionCenter } from "@/components/webhook-subscription-center";
import { TokenManager, type TokenRow } from "./token-manager";
import { normalizeSettingsTab, SETTINGS_TABS } from "../nav-items";

// 「AI配置」页装两类东西：右侧助手的设置（记忆条数 + 个人上下文）与个人访问令牌。
// 助手设置原先藏在工作台助手卡片右上角的「设置」里，2026-10 助手改成右侧常驻面板后并入本页。
// 时区与飞书绑定在顶栏「设置」菜单的小窗里；令牌原先是独立的 /settings/tokens，
// 也已并入本页（老路由留作跳转）。飞书 OAuth 绑定完成后仍回跳本页（?feishu=...）。
// 2026-12 起令牌带治理策略（执行模式 + 权限域），页面下方多了一块「开放控制台」。
// 页面按 ?tab= 分模块渲染（assistant/skills/tokens/mcp，缺省 assistant）：
// 顶栏「AI配置 ▾」下拉、移动端菜单与页内胶囊 Tab 共用 nav-items 的 SETTINGS_TABS。
const FEISHU_NOTICE: Record<string, { text: string; ok: boolean }> = {
  bound: { text: "飞书绑定成功。", ok: true },
  state_error: { text: "绑定校验失败，请重试。", ok: false },
  conflict: { text: "该飞书账号已绑定其他用户。", ok: false },
  error: { text: "绑定失败，请稍后重试。", ok: false },
};

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ feishu?: string; tab?: string | string[] }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");

  const { feishu, tab: tabParam } = await searchParams;
  const tab = normalizeSettingsTab(tabParam);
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
    params: toolParamsOf(entry.action),
  }));

  // 站点对外地址的兜底值；浏览器里一律以当前站点为准（见 mcp-hub.tsx 的 useSiteOrigin）
  const siteUrl = process.env.AGILECAMPUS_URL ?? "";

  return (
    <main className="mx-auto max-w-5xl space-y-8 py-5 sm:py-8" data-tutorial="settings-page">
      <div className="space-y-4">
        <header className="space-y-1">
          <h1 className="font-display text-2xl font-semibold text-ink">AI配置</h1>
          <p className="text-sm text-ink-soft">
            管理 AI 助手记忆、个人技能、MCP 与访问令牌，以及飞书 / 钉钉 / 外部 Bot 消息推送通道。
          </p>
        </header>

        <nav aria-label="AI配置模块" className="flex flex-wrap items-center gap-1.5" data-tutorial="settings-tabs">
          {SETTINGS_TABS.map((item) => {
            const isActive = item.key === tab;
            return (
              <Link
                key={item.key}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={`rounded-full px-3.5 py-1.5 text-sm transition-colors duration-300 ${
                  isActive
                    ? "bg-primary-soft font-medium text-primary"
                    : "text-ink-soft hover:bg-primary-soft hover:text-primary"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      </div>

      {notice && (
        <p
          className={`rounded-field border px-3 py-2 text-sm ${
            notice.ok ? "border-done/30 bg-done/10 text-done" : "border-high/30 bg-high/10 text-high"
          }`}
        >
          {notice.text}
        </p>
      )}

      {tab === "assistant" && (
      <section className="space-y-4">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-semibold text-ink">AI 助手</h2>
          <p className="text-sm text-ink-soft">
            右侧面板的助手每一轮看多少上文，以及它了解你的哪些背景。
          </p>
        </div>

        <div className="ac-card space-y-4 p-5" data-tutorial="ai-helper-settings">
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
      )}

      {tab === "skills" && (
      <section className="space-y-4">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-semibold text-ink">技能</h2>
          <p className="text-sm text-ink-soft">
            让助手学会你的固定做法：内置几种常用工作流，也可以导入或手写自己的技能。
          </p>
        </div>

        <div className="ac-card p-5" data-tutorial="ai-skills">
          <SkillManager
            builtin={BUILTIN_SKILLS.map((s) => ({
              name: s.name,
              description: s.description,
            }))}
            skills={skills}
          />
        </div>
      </section>
      )}

      {tab === "mcp" && (
      <section className="space-y-6">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-semibold text-ink">MCP 与令牌</h2>
          <p className="text-sm text-ink-soft">
            管理个人访问令牌与 MCP 开放接入：新令牌默认启用幽灵审阅，写操作先生成待拍板提案，不直接落库。
          </p>
        </div>

        <div data-tutorial="personal-tokens">
          <TokenManager
            tokens={tokens}
            scopeLabels={TOKEN_SCOPES.map((value) => ({ value, label: SCOPE_LABELS[value] }))}
            defaultScopes={[...DEFAULT_TOKEN_SCOPES]}
            baseUrl={siteUrl}
          />
        </div>

        <McpHub
          baseUrl={siteUrl}
          tools={tools}
          labels={{ domain: DOMAIN_LABELS, scope: SCOPE_LABELS }}
          projects={myProjects
            .filter((p) => p.status === "active")
            .map((p) => ({ id: p.id, name: p.name }))}
          tasks={myTasks.map((t) => ({ id: t.id, title: t.title, projectName: t.projectName }))}
        />
      </section>
      )}

      {tab === "webhooks" && (
      <section className="space-y-4">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-semibold text-ink">消息推送</h2>
          <p className="text-sm text-ink-soft">
            配置你的飞书、钉钉或外部 Bot 接收通道，站内新提案、审批结果与临期任务将自动推送到手机端。
          </p>
        </div>

        <WebhookSubscriptionCenter baseUrl={siteUrl} />
      </section>
      )}
    </main>
  );
}
