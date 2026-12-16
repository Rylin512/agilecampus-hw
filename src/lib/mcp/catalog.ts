import { z } from "zod";
import {
  PLATFORM_ACTIONS,
  getPlatformAction,
  type PlatformActionMeta,
} from "@/lib/agent/platform-actions";
import { BUILTIN_SKILLS } from "@/lib/agent/skill-builtins";
import type { TokenExecutionMode, TokenScope } from "@/lib/proposals/types";

/**
 * MCP 目录：把平台动作注册表（src/lib/agent/platform-actions.ts）映射成标准 MCP Tool 定义，
 * 并把内置工作流（src/lib/agent/skill-builtins.ts）映射成 MCP Prompt。
 *
 * 平台动作是工具的唯一真相源——这里不另维护一份工具清单：
 * - 工具名 = 动作名里的「.」换成「__」（点号在部分模型的函数名规范里非法）；
 * - inputSchema 由各动作的 zod 入参经 z.toJSONSchema() 自动生成（取输入侧视图：带默认值的字段可选）；
 * - 某个令牌能看到、能调用哪些工具，由动作元数据（access / domain / ghostCapable）
 *   与令牌治理策略（执行模式 + 权限域）共同决定，见 effectFor()。
 */

export const MCP_SERVER_NAME = "agilecampus";
export const MCP_SERVER_TITLE = "AgileCampus 敏捷校园";
export const MCP_SERVER_VERSION = "0.2.0";

/** initialize 里对外声明的能力：三类内容都不支持服务端推送变更 */
export const MCP_CAPABILITIES = {
  tools: { listChanged: false },
  resources: { subscribe: false, listChanged: false },
  prompts: { listChanged: false },
} as const;

export const MCP_SERVER_INSTRUCTIONS = [
  "AgileCampus（敏捷校园）是高校实验室与课程团队的项目管理平台。本网关把全平台动作暴露为 MCP 工具。",
  "工具名规则：平台动作名里的「.」写成「__」，例如 task.create → task__create、project.list → project__list。",
  "先读后写：projectId / taskId 等一切 id 只能来自工具返回（project__list、task__list、task__get）或项目快照，不要臆造，也不要让用户去地址栏抄 uuid。",
  "令牌治理：令牌分「幽灵审阅 / 直接写入」两种执行模式，并带权限域（read、task:write、resource:write、library:write、destructive）。tools/list 只列出本令牌可调用的工具。",
  "幽灵审阅模式下，写工具不落库，只生成一条待人类在看板或群聊拍板的提案，并立刻返回回执（structuredContent 里的 applied=false、proposalId、status）。此时必须如实告诉用户「已提交待审，尚未生效」，不得说已完成、已写入。",
  "tools/call 的参数里可带 _meta 对象（见幽灵工具的 inputSchema）：reason（一句话动机，展示给拍板的人，建议每次写操作都带上）、projectId（仅 team__resource__end 生效，指定提案归属的项目）、groupId（指定提案路由到本人在的哪个群聊，不填则按项目 / 团队自动匹配）。",
  "除工具外还有两类内容：resources/list 列出你能访问的项目快照（agilecampus://project/<projectId>，用 resources/read 读取进度、里程碑与未完成任务）与项目 SKILL.md（agilecampus://project/<projectId>/skill.md，用 resources/read 读取 Markdown 原文）；prompts/list 列出内置工作流（周报、任务拆解、风险扫描、会议纪要、项目复盘），用 prompts/get 取正文。",
  "读取项目规范请先调 project__skill__read（按 projectId 直达项目 SKILL.md 全文，超上限时只回下载信息、绝不截断）；任务附件先用 task__attachment__list 拿到 attachmentId 再调 task__attachment__download；资源库文件原文用 library__item__download。",
  "download 类工具按返回分流：kind=\"text\" 时 text 即原文；kind=\"download\" 时必须用你 MCP 配置里的同一枚令牌、以 Authorization: Bearer 请求头访问 downloadUrl 把二进制原文下载到本地再处理。严禁把令牌拼进 URL 查询参数，也不要把 downloadUrl 当公开链接分享。",
].join("\n");

// ------------------------------------------------------------------ 工具名

export function actionToToolName(action: string): string {
  return action.replace(/\./g, "__");
}

const ACTION_BY_TOOL_NAME = new Map<string, string>(
  Object.keys(PLATFORM_ACTIONS).map((action) => [actionToToolName(action), action]),
);

export function toolNameToAction(toolName: string): string | undefined {
  return ACTION_BY_TOOL_NAME.get(toolName);
}

// ------------------------------------------------------------------ 权限域

/** 写动作所属业务域 → 所需权限域。 */
// 契约（proposals/types.ts）只单列了任务、资源、资源库三个写域：项目里的里程碑 / 留言 / 属性
// 属于任务管理，归 task:write；其余域（团队管理、群聊、审批、账号设置）的写操作没有更细的域，
// 一律按「高危」处理，须令牌主人显式授权。
const WRITE_SCOPE_BY_DOMAIN: Record<string, TokenScope> = {
  task: "task:write",
  project: "task:write",
  resource: "resource:write",
  library: "library:write",
};

export function requiredScopeFor(meta: PlatformActionMeta): TokenScope {
  if (meta.access === "read") return "read";
  if (meta.access === "destructive") return "destructive";
  return WRITE_SCOPE_BY_DOMAIN[meta.domain] ?? "destructive";
}

export const SCOPE_LABELS: Record<TokenScope, string> = {
  read: "读取",
  "task:write": "任务写入",
  "resource:write": "资源登记",
  "library:write": "资源库写入",
  destructive: "高危操作",
};

export const SCOPE_DESCRIPTIONS: Record<TokenScope, string> = {
  read: "查看项目、任务、消息、审批、资源库等一切只读动作",
  "task:write": "新建 / 修改 / 完成任务，以及里程碑、留言、自定义属性",
  "resource:write": "登记与结束算力等团队资源的占用",
  "library:write": "资源库的上传、改名、移动、复制与版本恢复",
  destructive: "删除 / 解散 / 移出 / 清空类动作，以及团队管理、群聊、审批、账号设置这类未单列的写操作",
};

// ------------------------------------------------------------------ 令牌策略 → 执行效果

export type TokenPolicy = {
  executionMode: TokenExecutionMode;
  scopes: readonly TokenScope[];
};

export type ToolEffect =
  /** 立即执行并落库（只读动作，或直接写入令牌下的写动作） */
  | { kind: "direct"; scope: TokenScope }
  /** 幽灵审阅：不落库，只生成待审提案 */
  | { kind: "proposal"; scope: TokenScope }
  | { kind: "blocked"; scope: TokenScope; reason: "missing_scope" | "ghost_unsupported" };

/**
 * 给定动作元数据与令牌策略，判定这个令牌调用它会怎样。
 * 高危动作在幽灵审阅令牌下永不执行——删掉的东西没法用一张「提案卡」预览。
 */
export function effectFor(meta: PlatformActionMeta, policy: TokenPolicy): ToolEffect {
  const scope = requiredScopeFor(meta);
  if (!policy.scopes.includes(scope)) return { kind: "blocked", scope, reason: "missing_scope" };
  if (meta.access === "read") return { kind: "direct", scope };
  if (policy.executionMode === "ghost_review") {
    return meta.access === "write" && meta.ghostCapable
      ? { kind: "proposal", scope }
      : { kind: "blocked", scope, reason: "ghost_unsupported" };
  }
  return { kind: "direct", scope };
}

const GHOST_MODE_HINT = "如确需直接执行，请令牌主人在「设置 → AI配置 → 开放控制台」把该令牌改为「直接写入」";

export function blockedMessage(
  effect: Extract<ToolEffect, { kind: "blocked" }>,
  meta: PlatformActionMeta,
): string {
  if (effect.reason === "missing_scope") {
    return `令牌缺少权限域「${SCOPE_LABELS[effect.scope]}」（${effect.scope}），无权调用本工具。请令牌主人在「设置 → AI配置 → 开放控制台」为该令牌勾选后再试。`;
  }
  return meta.access === "destructive"
    ? `高危动作在幽灵审阅令牌下永不执行（删除 / 解散类操作无法以提案形式预览）。${GHOST_MODE_HINT}，并勾选「高危操作」权限域。`
    : `该动作无法转成待审提案，幽灵审阅令牌下不可用。${GHOST_MODE_HINT}。`;
}

// ------------------------------------------------------------------ 目录与工具定义

export const DOMAIN_LABELS: Record<string, string> = {
  team: "团队",
  project: "项目",
  task: "任务",
  resource: "算力资源",
  library: "资源库",
  message: "消息",
  approval: "审批",
  me: "个人设置",
};

export const ACCESS_LABELS: Record<PlatformActionMeta["access"], string> = {
  read: "只读",
  write: "写入",
  destructive: "高危",
};

export type CatalogEntry = {
  action: string;
  toolName: string;
  description: string;
  meta: PlatformActionMeta;
  /** 调用本动作所需的令牌权限域 */
  scope: TokenScope;
};

let catalogCache: CatalogEntry[] | null = null;

export function listCatalog(): CatalogEntry[] {
  if (!catalogCache) {
    catalogCache = Object.entries(PLATFORM_ACTIONS).map(([action, def]) => ({
      action,
      toolName: actionToToolName(action),
      description: def.description,
      meta: def.meta,
      scope: requiredScopeFor(def.meta),
    }));
  }
  return catalogCache;
}

const schemaCache = new Map<string, Record<string, unknown>>();

/**
 * 动作入参的 JSON Schema。转换失败不该拖垮 tools/list：兜底成一个空对象 schema，
 * 真正的校验始终由执行时的 zod safeParse 负责。
 */
export function inputSchemaFor(action: string): Record<string, unknown> {
  const cached = schemaCache.get(action);
  if (cached) return cached;

  const def = getPlatformAction(action);
  let schema: Record<string, unknown> = { type: "object", properties: {} };
  try {
    if (def) {
      const json = z.toJSONSchema(def.input, {
        io: "input",
        unrepresentable: "any",
      }) as Record<string, unknown>;
      // $schema 是文档级声明，嵌在工具定义里只会添噪；additionalProperties 统一关掉，入参都是定长对象
      delete json.$schema;
      schema = { ...json, type: "object", additionalProperties: false };
    }
  } catch (e) {
    console.error(`[mcp catalog] ${action} 的入参无法转成 JSON Schema`, e);
  }

  schemaCache.set(action, schema);
  return schema;
}

export type McpParam = {
  name: string;
  type: string;
  required: boolean;
  description?: string;
};

/** 工具入参的参数清单，取自 inputSchema：设置页的「参数预览」用，不另维护 */
export function toolParamsOf(action: string): McpParam[] {
  const schema = inputSchemaFor(action);
  if (!isRecord(schema.properties)) return [];
  const required = new Set(
    Array.isArray(schema.required) ? schema.required.filter((value): value is string => typeof value === "string") : [],
  );
  return Object.entries(schema.properties).map(([name, raw]) => {
    if (!isRecord(raw)) return { name, type: "any", required: required.has(name) };
    const type = Array.isArray(raw.type)
      ? raw.type.filter((t) => t !== "null").join(" | ") || "null"
      : typeof raw.type === "string"
        ? raw.type
        : "any";
    return {
      name,
      type,
      required: required.has(name),
      ...(typeof raw.description === "string" && { description: raw.description }),
    };
  });
}

export type McpToolDefinition = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    openWorldHint: false;
  };
};

function toolDescription(entry: CatalogEntry, effect: Exclude<ToolEffect, { kind: "blocked" }>): string {
  if (effect.kind === "proposal") {
    return `${entry.description}。幽灵审阅模式：本工具不直接写入，只生成一条待人类拍板的提案并原样返回（applied=false）——请如实告知用户「已提交待审，尚未生效」。可在入参的 _meta 里附 reason 说明动机。`;
  }
  if (entry.meta.access === "destructive") {
    return `${entry.description}。不可恢复的高危动作，执行前务必向用户确认对象。`;
  }
  return entry.description;
}

// 幽灵工具入参里可选的 _meta。MCP 客户端里模型只能填工具的 arguments，填不了 JSON-RPC 的 params._meta，
// 所以把它列进入参 schema，模型才看得见、用得上（网关两处都认，见 server.ts 的 splitInlineMeta）。
const GHOST_META_SCHEMA = {
  type: "object",
  description: "可选：补充这次提案的动机与归属，不填也能提交。",
  properties: {
    reason: {
      type: "string",
      minLength: 1,
      maxLength: 500,
      description: "一句话动机，原样展示给拍板的人",
    },
    projectId: {
      type: "string",
      format: "uuid",
      description: "仅 team__resource__end 生效：提案归属的项目；不填取该团队最近的进行中项目",
    },
    groupId: {
      type: "string",
      format: "uuid",
      description: "提案路由到本人在的群聊（须是本人加入的群）；不填按项目 / 团队自动匹配",
    },
  },
  additionalProperties: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 幽灵工具的入参 schema：动作自己的入参之外多列一个可选的 _meta（不动缓存里的基础 schema） */
function proposalInputSchema(action: string): Record<string, unknown> {
  const schema = inputSchemaFor(action);
  if (!isRecord(schema.properties)) return schema;
  return { ...schema, properties: { ...schema.properties, _meta: GHOST_META_SCHEMA } };
}

/** 某个令牌能看到的工具清单（被策略挡掉的工具不出现，免得模型反复去调注定失败的工具）。 */
export function listMcpTools(policy: TokenPolicy): McpToolDefinition[] {
  return listCatalog().flatMap((entry) => {
    const effect = effectFor(entry.meta, policy);
    if (effect.kind === "blocked") return [];
    return [
      {
        name: entry.toolName,
        title: entry.description,
        description: toolDescription(entry, effect),
        inputSchema:
          effect.kind === "proposal" ? proposalInputSchema(entry.action) : inputSchemaFor(entry.action),
        annotations: {
          readOnlyHint: entry.meta.access === "read",
          // 提案不落库，对系统没有破坏性；只有真会执行的高危动作才标 destructive
          destructiveHint: effect.kind === "direct" && entry.meta.access === "destructive",
          openWorldHint: false,
        },
      },
    ];
  });
}

// ------------------------------------------------------------------ prompts：内置工作流

export type McpPromptDefinition = { name: string; description: string };

/** 内置工作流即 MCP Prompt：名字、说明原样取自 skill-builtins */
export function listMcpPrompts(): McpPromptDefinition[] {
  return BUILTIN_SKILLS.map(({ name, description }) => ({ name, description }));
}

export function getMcpPrompt(name: string) {
  return BUILTIN_SKILLS.find((skill) => skill.name === name) ?? null;
}

// 内置工作流原写给站内助手，正文里引用的是站内工具名。经 MCP 使用时按下表换成 MCP 工具，
// 没有对应物的（文档生成、技能读写）改成直接交付文字——免得外部 Agent 去调不存在的工具。
const PROMPT_ADAPTER_NOTE = [
  "使用说明：这份工作流原写给 AgileCampus 站内助手，正文里的工具名请按下面的对应关系换成 MCP 工具（工具名规则：动作名里的「.」写成「__」）。",
  "- query_progress → 用 resources/read 读取项目快照 agilecampus://project/<projectId>，或调 project__list / task__list",
  "- list_tasks → task__list；list_members → team__members__list；list_project_activity → project__comment__list；list_dependencies → task__get（前后置依赖）",
  "- decompose_tasks、update_tasks → task__create、task__update（幽灵审阅令牌下只生成待审提案，必须如实告知用户「已提交待审，尚未生效」）",
  "- edit_task_links：MCP 网关不提供依赖编辑动作，依赖关系可用 task__get 读取；需要调整时请提示用户在项目页面手动操作",
  "- find_contact：MCP 网关不提供全局联系人搜索，请用 team__members__list 或 message__conversations 按用户名匹配",
  "- create_file、save_file_to_task、read_skill（个人技能）：MCP 网关不提供文档生成与个人技能读写，成稿直接以 Markdown 文字交付；项目 SKILL.md 用 project__skill__read 读取",
].join("\n");

/** 取某条工作流的正文；未知名返回空数组 */
export function promptMessages(name: string): Array<{ role: "user"; content: { type: "text"; text: string } }> {
  const skill = getMcpPrompt(name);
  if (!skill) return [];
  return [{ role: "user", content: { type: "text", text: `${PROMPT_ADAPTER_NOTE}\n\n---\n\n${skill.instructions}` } }];
}

// ------------------------------------------------------------------ resources 模板：项目 SKILL.md

export const PROJECT_SKILL_RESOURCE_URI_TEMPLATE = "agilecampus://project/{projectId}/skill.md";

export function projectSkillResourceUri(projectId: string): string {
  return `agilecampus://project/${projectId}/skill.md`;
}

export type McpResourceTemplateDefinition = {
  uriTemplate: string;
  name: string;
  description: string;
  mimeType: string;
};

/** resources/templates/list 的注册表：当前只有项目 SKILL.md 一种模板 */
export function listMcpResourceTemplates(): McpResourceTemplateDefinition[] {
  return [
    {
      uriTemplate: PROJECT_SKILL_RESOURCE_URI_TEMPLATE,
      name: "项目 SKILL.md",
      description: "该项目的规范与排坑记录（团队资源库「项目 Skill」文件夹中的标准 SKILL.md，只读）",
      mimeType: "text/markdown",
    },
  ];
}
