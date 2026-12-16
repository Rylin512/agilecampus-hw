// 顶栏导航的单一来源：桌面胶囊（nav-links）与移动端菜单（mobile-nav）共用。
// key 是分区前缀（用于判定当前页），href 是点击跳转目标。
// 消息不在这里：入口固定在顶栏右侧的「消息」按钮（AI 助手旁），见 messages-panel.tsx 的 MessagesToggle。
export const NAV_ITEMS = [
  { key: "/dashboard", href: "/dashboard", label: "工作台" },
  { key: "/projects", href: "/projects", label: "所有项目" },
  { key: "/teams", href: "/teams", label: "我的团队" },
  { key: "/library", href: "/library", label: "资源库" },
  { key: "/settings", href: "/settings", label: "AI配置" },
] as const;

// 「AI配置」页内的四个模块：顶栏下拉、移动端菜单与页内胶囊 Tab 共用这一份定义，
// 用 ?tab= 查询参数切换（不拆子路由）。旧参数 tokens 自动映射到 mcp，非法或缺省值回退到 assistant。
export const SETTINGS_TABS = [
  { key: "assistant", href: "/settings?tab=assistant", label: "助手与记忆" },
  { key: "skills", href: "/settings?tab=skills", label: "个人技能" },
  { key: "mcp", href: "/settings?tab=mcp", label: "MCP 与令牌" },
  { key: "webhooks", href: "/settings?tab=webhooks", label: "消息推送" },
] as const;

export type SettingsTabKey = (typeof SETTINGS_TABS)[number]["key"];

export function normalizeSettingsTab(
  value: string | string[] | null | undefined,
): SettingsTabKey {
  const v = Array.isArray(value) ? value[0] : value;
  if (v === "tokens") return "mcp";
  return SETTINGS_TABS.some((t) => t.key === v) ? (v as SettingsTabKey) : "assistant";
}

// 当前路径落在哪个导航分区（含子页）
export function activeNavKey(pathname: string): string {
  // 团队资源库也归到「资源库」分区，而不是「我的团队」
  if (/^\/teams\/[^/]+\/library(?:\/|$)/.test(pathname)) return "/library";
  for (const it of NAV_ITEMS) {
    if (pathname.startsWith(it.key)) return it.key;
  }
  return "";
}
