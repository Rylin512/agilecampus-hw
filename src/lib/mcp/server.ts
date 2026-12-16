import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { dmGroupMembers, milestones, projects, users } from "@/db/schema";
import type { ApiTokenPolicy } from "@/lib/api-token";
import { authenticateBearerWithPolicy } from "@/lib/agent-auth";
import { getPlatformAction } from "@/lib/agent/platform-actions";
import { assertSameOrigin } from "@/lib/documents/http";
import { AppError, ForbiddenError } from "@/lib/errors";
import { getProjectDetail, getProjectForUser, listMyProjects, validateDateRange } from "@/lib/project";
import { submitProposal } from "@/lib/proposals/bridge";
import {
  TOKEN_SCOPES,
  type ProposalOperation,
  type ProposalView,
  type SubmitProposalInput,
} from "@/lib/proposals/types";
import { listProjectIdsWithSkillFile, readProjectSkillFileForAgent } from "@/lib/library/project-skill";
import { getResourceUsageDetail } from "@/lib/resource";
import { getTaskDetail, listProjectTasks, requireTaskWrite } from "@/lib/task";
import { getTeamMembership, listTeamMembers } from "@/lib/team";
import { resolveUserTimeZone } from "@/lib/time-pref";
import { todayIn } from "@/lib/time";
import {
  MCP_CAPABILITIES,
  MCP_SERVER_INSTRUCTIONS,
  MCP_SERVER_NAME,
  MCP_SERVER_TITLE,
  MCP_SERVER_VERSION,
  blockedMessage,
  effectFor,
  getMcpPrompt,
  inputSchemaFor,
  listMcpPrompts,
  listMcpResourceTemplates,
  projectSkillResourceUri,
  listMcpTools,
  promptMessages,
  toolNameToAction,
  type TokenPolicy,
} from "./catalog";

/**
 * 原生 MCP 网关（Streamable HTTP 传输，JSON-RPC 2.0）。
 *
 * - 只做「无状态 JSON 响应」这一种传输形态：每个 POST 就是一次请求 / 一条通知，
 *   不开服务端推送的 SSE 流（GET 返回 405），也不签发会话——每次调用凭令牌自带身份与治理策略，
 *   任何一个实例都能处理任何一个请求。
 * - 治理分流在这里落地：只读动作直接执行；写动作看令牌的执行模式——
 *   幽灵审阅一律经 GHOST_ADAPTERS 转成提案并交给 submitProposal()，不碰任何写入口；
 *   直接写入才走平台动作本身。外部 Agent 与站内助手共用同一份业务规则。
 * - 除工具外还开放两类内容：resources（项目快照）与 prompts（内置工作流）。
 */

// ------------------------------------------------------------------ JSON-RPC 基础

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

type JsonRpcId = string | number | null;

function rpcResult(id: JsonRpcId, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: JsonRpcId, code: number, message: string, data?: unknown) {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

const JSON_TYPE = "application/json; charset=utf-8";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": JSON_TYPE, ...headers },
  });
}

/** 协议层错误（参数不合法、方法不存在）：带 JSON-RPC 错误码抛给分发处统一回包 */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/** 进 JSON-RPC 分发之前就要回包的情况（鉴权、传输层校验、信封不合法） */
class EarlyResponse {
  constructor(readonly response: Response) {}

  static invalidRequest(message: string) {
    return new EarlyResponse(jsonResponse(rpcError(null, INVALID_REQUEST, message), 400));
  }
}

// ------------------------------------------------------------------ 协议版本

// 支持的协议版本。客户端请求的版本在表内就原样回，否则回最新的那个。
// 不声明 2025-11-25：没有逐条核对过那一版新增的要求，不冒领。
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

// ------------------------------------------------------------------ 调用者与工具执行

/** 一次工具调用的发起者 */
export type McpCaller = {
  userId: string;
  policy: TokenPolicy;
  /** 提案上显示的来源名：「<令牌名称> via MCP」，沙盒则为「幽灵试跑沙盒」 */
  agentLabel: string;
  /** mcp：外部 MCP 客户端；sandbox：设置页的幽灵试跑沙盒 */
  channel: "mcp" | "sandbox";
  /** 本次请求的来源地址（供下载类动作拼绝对 downloadUrl）；沙盒无请求来源，保持为空走相对路径 */
  origin?: string;
};

/** tools/call 参数里可选的 _meta：给提案补归属与动机 */
export type CallMeta = {
  projectId?: string;
  groupId?: string;
  reason?: string;
};

export type ToolRunOutcome =
  | { kind: "direct"; data: unknown }
  | { kind: "proposal"; proposal: ProposalView }
  /** 被治理策略或参数校验挡下：属于工具执行失败，不是协议错误 */
  | { kind: "denied"; message: string };

export type CallToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function issueText(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}`)
    .join("；");
}

/**
 * JSON Schema 声明了 additionalProperties: false，运行时也必须拒绝未知字段，
 * 而不是让 zod 默认 strip 掉——拼错字段名对写操作尤其危险。
 */
function findUnknownArgumentKeys(
  schema: unknown,
  value: unknown,
  path = "",
): string[] {
  if (Array.isArray(value)) {
    if (!isPlainObject(schema) || !isPlainObject(schema.items)) return [];
    return value.flatMap((item, index) =>
      findUnknownArgumentKeys(schema.items, item, `${path}[${index}]`),
    );
  }
  if (!isPlainObject(value) || !isPlainObject(schema)) return [];
  const properties = isPlainObject(schema.properties) ? schema.properties : {};
  const out: string[] = [];
  for (const key of Object.keys(value)) {
    const childPath = path ? `${path}.${key}` : key;
    if (!Object.hasOwn(properties, key)) {
      if (schema.additionalProperties === false) out.push(childPath);
      continue;
    }
    out.push(...findUnknownArgumentKeys(properties[key], value[key], childPath));
  }
  return out;
}

/**
 * 执行一次工具调用，返回三种结局之一。未知工具抛 RpcError（协议层错误）；
 * 业务错误（越权、规则不满足）原样抛出，由调用处决定回包形态。
 */
export async function runToolCall(
  caller: McpCaller,
  toolName: string,
  args: Record<string, unknown> | undefined,
  meta: CallMeta = {},
): Promise<ToolRunOutcome> {
  const action = toolNameToAction(toolName);
  if (!action) throw new RpcError(INVALID_PARAMS, `未知工具：${toolName}`);

  const def = getPlatformAction(action);
  if (!def) throw new RpcError(INVALID_PARAMS, `未知工具：${toolName}`);

  const effect = effectFor(def.meta, caller.policy);
  if (effect.kind === "blocked") return { kind: "denied", message: blockedMessage(effect, def.meta) };

  // 入参里可能混着 _meta：先摘出来并入显式的 _meta，剩下的才交给动作自己的 schema 校验
  const { toolArgs, meta: callMeta } = splitInlineMeta(args, meta);
  const unknownKeys = findUnknownArgumentKeys(inputSchemaFor(action), toolArgs);
  if (unknownKeys.length > 0) {
    return { kind: "denied", message: `参数无效：未知字段 ${unknownKeys.join("、")}` };
  }
  const parsed = def.input.safeParse(toolArgs);
  if (!parsed.success) return { kind: "denied", message: `参数无效：${issueText(parsed.error)}` };

  if (effect.kind === "proposal") {
    const adapter = GHOST_ADAPTERS[action];
    // effectFor 只对 ghostCapable 的动作给出 proposal，而 ghostCapable 与适配器表一一对应（tests 有断言）
    if (!adapter) throw new AppError(`动作 ${action} 尚未接入幽灵提案`);
    const draft = await adapter(caller.userId, parsed.data as never, {
      agentLabel: caller.agentLabel,
      triggerEvent: `${caller.channel}.${action}`,
      reason: callMeta.reason,
      projectId: callMeta.projectId,
      groupId: callMeta.groupId,
    });
    const proposal = await submitProposal({ ...draft, actorId: caller.userId, source: "mcp_external" });
    return { kind: "proposal", proposal };
  }

  return { kind: "direct", data: await def.run(caller.userId, parsed.data, { origin: caller.origin }) };
}

function toolError(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function directResult(data: unknown): CallToolResult {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  return {
    content: [{ type: "text", text }],
    ...(isPlainObject(data) ? { structuredContent: data } : {}),
  };
}

const OPERATION_LABELS: Record<ProposalOperation["kind"], string> = {
  update_task: "修改任务",
  create_task: "新建任务",
  create_subtask: "新建子任务",
  edit_links: "调整依赖",
  end_resource: "结束资源占用",
  upload_attachment: "上传附件",
  create_skill_draft: "沉淀技能",
};

function operationSummary(op: ProposalOperation): string {
  switch (op.kind) {
    case "create_task":
    case "create_subtask":
      return `${OPERATION_LABELS[op.kind]}「${op.title}」`;
    case "update_task":
      return `${OPERATION_LABELS[op.kind]}「${op.taskTitle}」`;
    case "edit_links":
      return `${OPERATION_LABELS[op.kind]}「${op.predecessorTitle ?? op.predecessorId}」`;
    case "end_resource":
      return `${OPERATION_LABELS[op.kind]}「${op.resourceName}」`;
    case "upload_attachment":
      return `${OPERATION_LABELS[op.kind]}「${op.filename}」`;
    case "create_skill_draft":
      return `${OPERATION_LABELS[op.kind]}「${op.name}」`;
  }
}

const PROPOSAL_STATUS_TEXT: Record<ProposalView["status"], string> = {
  pending: "待审",
  committed: "已落库",
  rejected: "已拒绝",
  rolled_back: "已回滚",
  expired: "已过期",
};

/**
 * 幽灵回执：不等人拍板，立刻把「提案已受理」回给调用方。
 * structuredContent 顶层就是回执本体（applied / proposalId / status），
 * 完整提案随附在 proposal 里，方便调用方原样转述；status 以后由提案服务异步更新，
 * 调用方想知道后续结果要凭 proposalId 另查，不要指望这份回执会变。
 */
function proposalResult(proposal: ProposalView): CallToolResult {
  const operations = proposal.operations.map(operationSummary).join("、");
  const text = [
    "已提交待审提案，尚未写入（幽灵审阅模式，applied=false）。",
    `提案 ID：${proposal.id}（状态：${proposal.status}，${PROPOSAL_STATUS_TEXT[proposal.status]}）`,
    `提案：${proposal.title}`,
    `操作：${operations}`,
    `护栏：${proposal.guardrailReport.scoreText}`,
    "需人类在看板幽灵卡或群聊确认卡上拍板（commit / reject）后才生效。请如实转告用户：已提交待审，尚未生效。",
  ].join("\n");
  return {
    content: [{ type: "text", text }],
    structuredContent: {
      applied: false,
      mode: "ghost_review",
      proposalId: proposal.id,
      status: proposal.status,
      proposal,
    },
  };
}

/** 把业务错误翻成给模型看的工具执行失败：可预期错误给原因，其余不泄露内部细节 */
function toolFailure(e: unknown, tag: string): CallToolResult {
  if (e instanceof ForbiddenError) return toolError(e.message);
  if (e instanceof AppError) return toolError(e.message);
  console.error(tag, e);
  return toolError("服务器错误，请稍后重试");
}

// ------------------------------------------------------------------ 幽灵适配器：动作入参 → 提案

type GhostContext = {
  agentLabel: string;
  triggerEvent: string;
  reason?: string;
  projectId?: string;
  groupId?: string;
};

type GhostDraft = Omit<SubmitProposalInput, "actorId" | "source">;

// 入参类型记为 never：入参已由动作自己的 zod schema 校验过（runToolCall 里 safeParse），
// 各适配器内部再断言成与该 schema 对应的精确类型；注册表按动作名索引时不必退回 any。
type GhostAdapter = (userId: string, input: never, ctx: GhostContext) => Promise<GhostDraft>;

type TaskCreateInput = {
  projectId: string;
  title: string;
  description?: string;
  assigneeId?: string;
  startDate?: string;
  dueDate?: string;
  milestoneId?: string;
  priority?: "low" | "medium" | "high";
};

type TaskUpdateInput = {
  taskId: string;
  title?: string;
  description?: string | null;
  assigneeId?: string | null;
  milestoneId?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
  status?: "todo" | "doing" | "done";
  priority?: "low" | "medium" | "high";
  completionNote?: string | null;
};

type TaskCompleteInput = { taskId: string; completionNote: string };

type ResourceEndInput = { usageId: string };

// 提案路由到群聊：必须是本人在的群，否则等于替别人往群里塞卡片
async function resolveGroupId(userId: string, ctx: GhostContext): Promise<string | undefined> {
  if (!ctx.groupId) return undefined;
  const [membership] = await db
    .select({ userId: dmGroupMembers.userId })
    .from(dmGroupMembers)
    .where(and(eq(dmGroupMembers.groupId, ctx.groupId), eq(dmGroupMembers.userId, userId)));
  if (!membership) throw new ForbiddenError("只能把提案路由到本人所在的群聊");
  return ctx.groupId;
}

async function assigneeNameOf(assigneeId: string | null | undefined): Promise<string | null> {
  if (!assigneeId) return null;
  const [row] = await db.select({ name: users.name }).from(users).where(eq(users.id, assigneeId));
  return row?.name ?? null;
}

// 与 lib/task.ts 的校验同口径（那边的 validateAssignee / validateMilestone / validateTaskDates
// 没导出，这里在拟稿前预检一遍）：宁可当场告诉外部 Agent「负责人不是团队成员」，
// 也别存一条注定落不了库的提案。
async function assertAssigneeInTeam(assigneeId: string | null | undefined, teamId: string) {
  if (assigneeId && !(await getTeamMembership(assigneeId, teamId))) {
    throw new AppError("负责人不是团队成员");
  }
}

async function assertMilestoneInProject(projectId: string, milestoneId: string | null | undefined) {
  if (!milestoneId) return;
  const [row] = await db
    .select({ id: milestones.id })
    .from(milestones)
    .where(and(eq(milestones.id, milestoneId), eq(milestones.projectId, projectId)));
  if (!row) throw new AppError("里程碑不属于该项目");
}

function checkTaskDates(
  project: { startDate: string | null; endDate: string | null },
  startDate: string | null | undefined,
  dueDate: string | null | undefined,
) {
  validateDateRange(startDate, dueDate);
  if (startDate) {
    if (project.startDate && startDate < project.startDate) {
      throw new AppError("开始日期不能早于项目开始日期");
    }
    if (project.endDate && startDate > project.endDate) {
      throw new AppError("开始日期不能晚于项目结束日期");
    }
  }
  if (dueDate) {
    if (project.startDate && dueDate < project.startDate) {
      throw new AppError("结束日期不能早于项目开始日期");
    }
    if (project.endDate && dueDate > project.endDate) {
      throw new AppError("结束日期不能晚于项目结束日期");
    }
  }
}

const ghostCreateTask: GhostAdapter = async (userId, input, ctx) => {
  const { projectId, title, description, assigneeId, startDate, dueDate, milestoneId, priority } =
    input as TaskCreateInput;
  const access = await requireTaskWrite(userId, projectId);
  await assertAssigneeInTeam(assigneeId, access.project.teamId);
  await assertMilestoneInProject(projectId, milestoneId);
  checkTaskDates(access.project, startDate, dueDate);

  const assigneeName = await assigneeNameOf(assigneeId);
  const operation: ProposalOperation = {
    kind: "create_task",
    title,
    ...(description !== undefined && { description }),
    ...(priority !== undefined && { priority }),
    ...(startDate !== undefined && { startDate }),
    ...(dueDate !== undefined && { dueDate }),
    ...(assigneeId !== undefined && { assigneeId }),
    ...(assigneeName !== null && { assigneeName }),
    ...(milestoneId !== undefined && { milestoneId }),
  };
  return {
    projectId,
    groupId: await resolveGroupId(userId, ctx),
    agentLabel: ctx.agentLabel,
    triggerEvent: ctx.triggerEvent,
    title: `新建任务「${title}」`,
    reasoning:
      ctx.reason ??
      `${ctx.agentLabel} 请求在该项目中新建任务${assigneeName ? `并指派给 ${assigneeName}` : ""}${dueDate ? `，截止 ${dueDate}` : ""}。`,
    operations: [operation],
  };
};

const UPDATE_FIELD_LABELS: Record<string, string> = {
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

// 载入任务、过写权限，并把当前值整理成幽灵卡展示 before → after 用的快照
async function loadTaskForGhost(userId: string, taskId: string) {
  const detail = await getTaskDetail(userId, taskId);
  const access = await requireTaskWrite(userId, detail.projectId);
  return {
    detail,
    access,
    before: {
      status: detail.status,
      dueDate: detail.dueDate,
      startDate: detail.startDate,
      assigneeId: detail.assigneeId,
      assigneeName: detail.assigneeName,
      priority: detail.priority,
    },
    // 乐观锁基线：与 commit.ts 同一口径（toISOString），落库时版本漂移会被挡下
    expectedUpdatedAt: detail.updatedAt.toISOString(),
  };
}

const ghostUpdateTask: GhostAdapter = async (userId, input, ctx) => {
  const { taskId, ...patch } = input as TaskUpdateInput;
  const { detail, access, before, expectedUpdatedAt } = await loadTaskForGhost(userId, taskId);

  await assertAssigneeInTeam(patch.assigneeId, access.project.teamId);
  await assertMilestoneInProject(detail.projectId, patch.milestoneId);
  if (patch.startDate !== undefined || patch.dueDate !== undefined) {
    checkTaskDates(
      access.project,
      patch.startDate !== undefined ? patch.startDate : detail.startDate,
      patch.dueDate !== undefined ? patch.dueDate : detail.dueDate,
    );
  }

  const assigneeName =
    patch.assigneeId === undefined ? undefined : await assigneeNameOf(patch.assigneeId);
  const operation: ProposalOperation = {
    kind: "update_task",
    taskId,
    taskTitle: detail.title,
    expectedUpdatedAt,
    before,
    patch: {
      ...(patch.title !== undefined && { title: patch.title }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.status !== undefined && { status: patch.status }),
      ...(patch.priority !== undefined && { priority: patch.priority }),
      ...(patch.startDate !== undefined && { startDate: patch.startDate }),
      ...(patch.dueDate !== undefined && { dueDate: patch.dueDate }),
      ...(patch.assigneeId !== undefined && { assigneeId: patch.assigneeId }),
      ...(assigneeName !== undefined && { assigneeName }),
      ...(patch.milestoneId !== undefined && { milestoneId: patch.milestoneId }),
      ...(patch.completionNote !== undefined && { completionNote: patch.completionNote }),
    },
  };
  const changed = Object.keys(patch)
    .map((key) => UPDATE_FIELD_LABELS[key])
    .filter(Boolean);

  return {
    // 任务类提案的归属只能是任务所在项目：幽灵卡要落在拍板的人看得见的那张看板上
    projectId: detail.projectId,
    groupId: await resolveGroupId(userId, ctx),
    triggerTaskId: taskId,
    agentLabel: ctx.agentLabel,
    triggerEvent: ctx.triggerEvent,
    title: `修改任务「${detail.title}」`,
    reasoning:
      ctx.reason ??
      `${ctx.agentLabel} 请求修改该任务的${changed.join("、") || "部分字段"}。`,
    operations: [operation],
  };
};

const ghostCompleteTask: GhostAdapter = async (userId, input, ctx) => {
  const { taskId, completionNote } = input as TaskCompleteInput;
  const { detail, before, expectedUpdatedAt } = await loadTaskForGhost(userId, taskId);

  const operation: ProposalOperation = {
    kind: "update_task",
    taskId,
    taskTitle: detail.title,
    expectedUpdatedAt,
    before,
    patch: { status: "done", completionNote },
  };
  return {
    projectId: detail.projectId,
    groupId: await resolveGroupId(userId, ctx),
    triggerTaskId: taskId,
    agentLabel: ctx.agentLabel,
    triggerEvent: ctx.triggerEvent,
    title: `提交「${detail.title}」完成申请`,
    reasoning:
      ctx.reason ??
      `${ctx.agentLabel} 请求将任务标记为完成。完成说明：${completionNote}`,
    operations: [operation],
  };
};

// 资源占用挂在团队下而不是项目下：_meta 没指定项目时，兜底挂到该团队最近创建的进行中项目，
// 好让幽灵卡出现在拍板的人看得见的看板上。
const ghostEndResource: GhostAdapter = async (userId, input, ctx) => {
  const { usageId } = input as ResourceEndInput;
  const usage = await getResourceUsageDetail(userId, usageId);
  if (!usage.active) throw new AppError("该占用已结束");
  if (!usage.canEnd) throw new ForbiddenError("仅登记人或团队管理员可结束该占用");

  let projectId = ctx.projectId;
  if (!projectId) {
    const [recent] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.teamId, usage.teamId), eq(projects.status, "active")))
      .orderBy(desc(projects.createdAt))
      .limit(1);
    projectId = recent?.id;
  }
  if (!projectId) throw new AppError("无法确定提案归属的项目，请在 _meta.projectId 指定");
  // _meta 指定的项目必须是本人能访问的，否则提案会出现在别人团队的看板上
  if (!(await getProjectForUser(userId, projectId))) throw new ForbiddenError("无权访问提案归属的项目");

  const operation: ProposalOperation = {
    kind: "end_resource",
    usageId,
    resourceName: usage.resourceName,
  };
  return {
    projectId,
    groupId: await resolveGroupId(userId, ctx),
    agentLabel: ctx.agentLabel,
    triggerEvent: ctx.triggerEvent,
    title: `结束占用「${usage.resourceName}」`,
    reasoning:
      ctx.reason ??
      `${ctx.agentLabel} 请求结束 ${usage.userName} 登记的「${usage.resourceName}」占用。`,
    operations: [operation],
  };
};

const GHOST_ADAPTERS: Record<string, GhostAdapter> = {
  "task.create": ghostCreateTask,
  "task.update": ghostUpdateTask,
  "task.complete": ghostCompleteTask,
  "team.resource.end": ghostEndResource,
};

/** 有幽灵适配器的动作名：供测试断言它与元数据里的 ghostCapable 一一对应 */
export const GHOST_CAPABLE_ACTIONS = Object.keys(GHOST_ADAPTERS);

// ------------------------------------------------------------------ 各 JSON-RPC 方法

const initializeParams = z.object({
  protocolVersion: z.string().optional(),
  clientInfo: z
    .object({
      name: z.string().max(200).optional(),
      version: z.string().max(100).optional(),
    })
    .optional(),
});

const callMetaFields = {
  projectId: z.uuid().optional(),
  groupId: z.uuid().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
};
// JSON-RPC params._meta 是协议保留对象，允许客户端携带额外协议元数据（忽略未知键）；
// 但工具入参 schema 里的 _meta 声明了 additionalProperties: false，必须严格拒绝未知字段。
const callMetaSchema = z.object(callMetaFields);
const inlineCallMetaSchema = z.object(callMetaFields).strict();

const callParamsSchema = z.object({
  name: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).optional(),
  _meta: z.unknown().optional(),
});

/** 校验并取出 _meta 里的提案归属与动机；不合法按协议层参数错误抛出 */
export function parseCallMeta(raw: unknown): CallMeta {
  const meta = callMetaSchema.safeParse(raw ?? {});
  if (!meta.success) throw new RpcError(INVALID_PARAMS, `_meta 无效：${issueText(meta.error)}`);
  return meta.data;
}

/**
 * 从工具入参里摘出 _meta 并并入显式的 _meta（同名字段以 params._meta 为准），
 * 其余字段才交给动作自己的 schema 校验。不合法按协议层参数错误抛出。
 *
 * MCP 客户端里模型只能填工具的 arguments，填不了 JSON-RPC 的 params._meta，
 * 所以幽灵工具的入参 schema 里也列了 _meta（catalog.ts 的 GHOST_META_SCHEMA）。
 * 这里认的只有动机与归属：提案上的来源名一律是「<令牌名称> via MCP」，不由入参决定。
 */
export function splitInlineMeta(
  args: Record<string, unknown> | undefined,
  meta: CallMeta,
): { toolArgs: Record<string, unknown>; meta: CallMeta } {
  const { _meta: inline, ...toolArgs } = args ?? {};
  if (inline === undefined) return { toolArgs, meta };
  const parsed = inlineCallMetaSchema.safeParse(inline);
  if (!parsed.success) throw new RpcError(INVALID_PARAMS, `arguments._meta 无效：${issueText(parsed.error)}`);
  return {
    toolArgs,
    meta: {
      projectId: meta.projectId ?? parsed.data.projectId,
      groupId: meta.groupId ?? parsed.data.groupId,
      reason: meta.reason ?? parsed.data.reason,
    },
  };
}

const SANDBOX_AGENT_LABEL = "幽灵试跑沙盒";

function callerFromAuth(
  auth: ApiTokenPolicy,
  channel: McpCaller["channel"],
  origin?: string,
): McpCaller {
  return {
    userId: auth.userId,
    policy:
      channel === "sandbox"
        ? { executionMode: "ghost_review", scopes: TOKEN_SCOPES }
        : { executionMode: auth.executionMode, scopes: auth.scopes },
    agentLabel: channel === "sandbox" ? SANDBOX_AGENT_LABEL : `${auth.tokenName} via MCP`,
    channel,
    ...(origin ? { origin } : {}),
  };
}

/** 下载链接用的来源地址：优先反代头（多值只取第一个），回退请求 URL 自身 */
function mcpOrigin(req: Request): string {
  const host =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || req.headers.get("host");
  const url = new URL(req.url);
  const proto =
    req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    url.protocol.replace(/:$/, "");
  return host ? `${proto}://${host}` : url.origin;
}

type RpcRequest = { id: JsonRpcId | undefined; method: string; params?: unknown };

// ------------------------------------------------------------------ resources：项目快照

const projectResourceUri = (projectId: string) => `agilecampus://project/${projectId}`;

/** 只认 agilecampus://project/<uuid> 这一种；其余一律 null */
function projectIdOfResource(uri: string): string | null {
  const match = /^agilecampus:\/\/project\/([^/?#]+)$/.exec(uri);
  if (!match) return null;
  const id = match[1].toLowerCase();
  if (!z.uuid().safeParse(id).success) return null;
  return id;
}

/** 只认 agilecampus://project/<uuid>/skill.md 这一种；其余一律 null */
function skillProjectIdOfResource(uri: string): string | null {
  const match = /^agilecampus:\/\/project\/([^/?#]+)\/skill\.md$/.exec(uri);
  if (!match) return null;
  const id = match[1].toLowerCase();
  if (!z.uuid().safeParse(id).success) return null;
  return id;
}

const readResourceParams = z.object({ uri: z.string().min(1) });

// 项目快照里最多带多少条未完成任务：够还原「现在在忙什么」，又不至于把一次读取撑成整库导出
const SNAPSHOT_OPEN_TASK_LIMIT = 30;

async function projectSnapshot(userId: string, projectId: string) {
  const detail = await getProjectDetail(userId, projectId);
  const { project } = detail;
  const [tasks, teamMembers, myProjects, timezone] = await Promise.all([
    listProjectTasks(userId, projectId),
    listTeamMembers(project.teamId),
    listMyProjects(userId),
    resolveUserTimeZone(userId),
  ]);
  const openTasks = tasks
    .filter((t) => t.status !== "done")
    .sort((a, b) => (a.dueDate ?? "~").localeCompare(b.dueDate ?? "~"))
    .slice(0, SNAPSHOT_OPEN_TASK_LIMIT)
    .map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      dueDate: t.dueDate,
      assigneeName: t.assigneeName,
      ...(t.parentTaskId && { parentTaskId: t.parentTaskId }),
    }));

  return {
    today: todayIn(timezone),
    timezone,
    project: {
      id: project.id,
      name: project.name,
      description: project.description,
      status: project.status,
      startDate: project.startDate,
      endDate: project.endDate,
      teamId: project.teamId,
    },
    myRole: detail.role,
    members: teamMembers.map((m) => ({ id: m.id, name: m.name, role: m.role })),
    myProjects: myProjects.map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      teamId: p.teamId,
      teamName: p.teamName,
    })),
    taskTotal: detail.taskTotal,
    byStatus: detail.byStatus,
    milestones: detail.milestones.map((m) => ({
      id: m.id,
      title: m.title,
      targetDate: m.targetDate,
      status: m.status,
    })),
    openTasks,
    generatedAt: new Date().toISOString(),
  };
}

// ------------------------------------------------------------------ prompts：内置工作流

const promptGetParams = z.object({
  name: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

/** resources / prompts 都是只读内容：与只读工具一样，要有 read 权限域 */
function requireReadScope(caller: McpCaller) {
  if (!caller.policy.scopes.includes("read")) {
    throw new RpcError(INVALID_PARAMS, "令牌缺少权限域「读取」（read），无权读取资源与提示词");
  }
}

/** 分发一条请求。通知返回 null；协议层错误以 RpcError 抛出。 */
async function dispatch(
  caller: McpCaller,
  request: RpcRequest,
  tag: string,
): Promise<{ result: unknown } | null> {
  const isNotification = request.id === undefined;

  switch (request.method) {
    case "initialize": {
      const parsed = initializeParams.safeParse(request.params ?? {});
      if (!parsed.success) throw new RpcError(INVALID_PARAMS, `initialize 参数无效：${issueText(parsed.error)}`);
      const requested = parsed.data.protocolVersion;
      return {
        result: {
          protocolVersion:
            requested && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
              ? requested
              : LATEST_PROTOCOL_VERSION,
          capabilities: MCP_CAPABILITIES,
          serverInfo: { name: MCP_SERVER_NAME, title: MCP_SERVER_TITLE, version: MCP_SERVER_VERSION },
          instructions: MCP_SERVER_INSTRUCTIONS,
        },
      };
    }

    case "ping":
      return { result: {} };

    case "tools/list":
      return { result: { tools: listMcpTools(caller.policy) } };

    case "tools/call": {
      const parsed = callParamsSchema.safeParse(request.params ?? {});
      if (!parsed.success) throw new RpcError(INVALID_PARAMS, `tools/call 参数无效：${issueText(parsed.error)}`);
      const meta = parseCallMeta(parsed.data._meta);

      // 没带 id 的通知型 tools/call 不该白跑一趟写操作
      if (isNotification) return null;
      try {
        const outcome = await runToolCall(caller, parsed.data.name, parsed.data.arguments, meta);
        if (outcome.kind === "denied") return { result: toolError(outcome.message) };
        if (outcome.kind === "proposal") return { result: proposalResult(outcome.proposal) };
        return { result: directResult(outcome.data) };
      } catch (e) {
        if (e instanceof RpcError) throw e;
        return { result: toolFailure(e, tag) };
      }
    }

    case "resources/templates/list": {
      if (isNotification) return null;
      requireReadScope(caller);
      return { result: { resourceTemplates: listMcpResourceTemplates() } };
    }

    case "resources/list": {
      if (isNotification) return null;
      requireReadScope(caller);
      const mine = await listMyProjects(caller.userId);
      const withSkill = await listProjectIdsWithSkillFile(mine.map((p) => p.id));
      return {
        result: {
          resources: mine.flatMap((p) => [
            {
              uri: projectResourceUri(p.id),
              name: p.name,
              description: `项目快照 · ${p.teamName} · ${
                p.status === "active" ? "进行中" : "已归档"
              } · 任务 ${p.taskTotal}，已完成 ${p.doneCount}`,
              mimeType: "application/json",
            },
            ...(withSkill.has(p.id.toLowerCase())
              ? [
                  {
                    uri: projectSkillResourceUri(p.id),
                    name: `${p.name} SKILL.md`,
                    description: `项目 SKILL.md · ${p.teamName} · 只读`,
                    mimeType: "text/markdown",
                  },
                ]
              : []),
          ]),
        },
      };
    }

    case "resources/read": {
      if (isNotification) return null;
      requireReadScope(caller);
      const parsed = readResourceParams.safeParse(request.params ?? {});
      if (!parsed.success) {
        throw new RpcError(INVALID_PARAMS, `resources/read 参数无效：${issueText(parsed.error)}`);
      }
      const skillProjectId = skillProjectIdOfResource(parsed.data.uri);
      if (skillProjectId) {
        let skill: Awaited<ReturnType<typeof readProjectSkillFileForAgent>>;
        try {
          skill = await readProjectSkillFileForAgent(caller.userId, skillProjectId);
        } catch (e) {
          // 与项目快照同一口径：无权与不存在不向外区分
          if (e instanceof ForbiddenError)
            throw new RpcError(INVALID_PARAMS, "无权读取该项目，或项目不存在");
          throw e;
        }
        const text = !skill.found
          ? `该项目尚未建立 SKILL.md 文件（标准文件名：${skill.filename}）。`
          : skill.oversize
            ? `项目 SKILL.md「${skill.filename}」超过直出上限，请用同一 Bearer 令牌请求 ${caller.origin ?? ""}${skill.downloadPath} 下载原文。`
            : skill.content;
        return {
          result: {
            contents: [{ uri: projectSkillResourceUri(skillProjectId), mimeType: "text/markdown", text }],
          },
        };
      }
      const projectId = projectIdOfResource(parsed.data.uri);
      if (!projectId) throw new RpcError(INVALID_PARAMS, `资源 URI 无效：${parsed.data.uri}`);
      let snapshot: Awaited<ReturnType<typeof projectSnapshot>>;
      try {
        snapshot = await projectSnapshot(caller.userId, projectId);
      } catch (e) {
        // 无权访问与不存在回同一句话：不向外部 Agent 泄露项目是否存在
        if (e instanceof ForbiddenError) throw new RpcError(INVALID_PARAMS, "无权读取该项目，或项目不存在");
        throw e;
      }
      return {
        result: {
          contents: [
            {
              uri: projectResourceUri(projectId),
              mimeType: "application/json",
              text: JSON.stringify(snapshot, null, 2),
            },
          ],
        },
      };
    }

    case "prompts/list": {
      if (isNotification) return null;
      requireReadScope(caller);
      return { result: { prompts: listMcpPrompts() } };
    }

    case "prompts/get": {
      if (isNotification) return null;
      requireReadScope(caller);
      const parsed = promptGetParams.safeParse(request.params ?? {});
      if (!parsed.success) {
        throw new RpcError(INVALID_PARAMS, `prompts/get 参数无效：${issueText(parsed.error)}`);
      }
      const messages = promptMessages(parsed.data.name);
      if (messages.length === 0) throw new RpcError(INVALID_PARAMS, `未知的提示词：${parsed.data.name}`);
      return {
        result: { description: getMcpPrompt(parsed.data.name)?.description, messages },
      };
    }

    default:
      // 通知没有回包，未知方法也只能沉默（JSON-RPC 2.0 §4.1）
      if (isNotification) return null;
      throw new RpcError(METHOD_NOT_FOUND, `Method not found：${request.method}`);
  }
}

function parseEnvelope(raw: unknown): RpcRequest {
  if (Array.isArray(raw)) throw EarlyResponse.invalidRequest("Invalid Request：不支持批量请求，请逐条发送");
  if (!isPlainObject(raw)) throw EarlyResponse.invalidRequest("Invalid Request：请求体须是 JSON-RPC 对象");
  if (raw.jsonrpc !== "2.0" || typeof raw.method !== "string") {
    throw EarlyResponse.invalidRequest("Invalid Request：须含 jsonrpc=\"2.0\" 与字符串 method");
  }
  const id = raw.id;
  if (id !== undefined && id !== null && typeof id !== "string" && !(typeof id === "number" && Number.isFinite(id))) {
    throw EarlyResponse.invalidRequest("Invalid Request：id 须为字符串或数字");
  }
  return { id: id as JsonRpcId | undefined, method: raw.method, params: raw.params };
}

// ------------------------------------------------------------------ HTTP 入口

function unauthorizedResponse(): Response {
  return jsonResponse(
    { error: "令牌无效或缺失" },
    401,
    // 与 RFC 6750 一致：告诉客户端这里认 Bearer，MCP 客户端据此弹出令牌配置
    { "www-authenticate": 'Bearer realm="agilecampus-mcp"' },
  );
}

function checkTransport(req: Request): EarlyResponse | null {
  const contentType = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return new EarlyResponse(jsonResponse({ error: "Content-Type 须为 application/json" }, 415));
  }
  const accept = req.headers.get("accept");
  if (accept && !/application\/json|text\/event-stream|\*\/\*/i.test(accept)) {
    return new EarlyResponse(
      jsonResponse({ error: "Accept 须包含 application/json 或 text/event-stream" }, 406),
    );
  }
  return null;
}

/** 握手之后每次请求都应带协商好的协议版本；对不上按协议回 400 */
function unsupportedProtocolVersion(req: Request): EarlyResponse | null {
  const version = req.headers.get("mcp-protocol-version");
  if (!version || (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(version)) return null;
  return new EarlyResponse(jsonResponse(rpcError(null, INVALID_REQUEST, `不支持的协议版本：${version}`), 400));
}

/** POST /api/mcp：Streamable HTTP 的唯一入口（请求与通知都走这里） */
export async function handleMcpPost(req: Request): Promise<Response> {
  const TAG = "[POST /api/mcp]";

  // 浏览器带 Origin 时必须同源：Bearer 令牌不随请求自动携带，这里挡的是配置错误与 DNS 重绑定
  try {
    assertSameOrigin(req);
  } catch {
    return jsonResponse({ error: "跨站请求被拒绝" }, 403);
  }

  const auth = await authenticateBearerWithPolicy(req);
  if (!auth) return unauthorizedResponse();

  const transport = checkTransport(req);
  if (transport) return transport.response;

  let raw: unknown;
  try {
    raw = JSON.parse(await req.text());
  } catch {
    return jsonResponse(rpcError(null, PARSE_ERROR, "Parse error：请求体不是合法 JSON"), 400);
  }

  let request: RpcRequest;
  try {
    request = parseEnvelope(raw);
  } catch (e) {
    if (e instanceof EarlyResponse) return e.response;
    throw e;
  }

  // 协议版本头在握手之后才有约束力：有的客户端在 initialize 上就预先带一个更新的版本号，
  // 这时版本由请求体里的 protocolVersion 协商，不能凭请求头把握手挡掉
  if (request.method !== "initialize") {
    const unsupported = unsupportedProtocolVersion(req);
    if (unsupported) return unsupported.response;
  }

  const caller = callerFromAuth(auth, "mcp", mcpOrigin(req));
  const isNotification = request.id === undefined;
  try {
    const handled = await dispatch(caller, request, TAG);
    // JSON-RPC 2.0 §4.1：没有 id 的请求是通知，任何方法都不回包（202 Accepted，无响应体）
    if (isNotification || !handled) return new Response(null, { status: 202 });
    return jsonResponse(rpcResult(request.id ?? null, handled.result));
  } catch (e) {
    // 通知处理过程中出错同样不能回错误响应，保持静默 202
    if (isNotification) return new Response(null, { status: 202 });
    if (e instanceof RpcError) return jsonResponse(rpcError(request.id ?? null, e.code, e.message, e.data));
    console.error(TAG, e);
    return jsonResponse(rpcError(request.id ?? null, INTERNAL_ERROR, "Internal error"));
  }
}

/** GET /api/mcp：本网关不提供服务端推送的 SSE 流，按协议返回 405 */
export function handleMcpGet(): Response {
  return new Response(null, { status: 405, headers: { allow: "POST, DELETE" } });
}

/**
 * DELETE /api/mcp：客户端收工时会调它来结束会话。本网关无状态、没有会话可结束，
 * 验过令牌就幂等返回 200——不验的话这里会成一个探测令牌是否有效的旁路。
 */
export async function handleMcpDelete(req: Request): Promise<Response> {
  if (!(await authenticateBearerWithPolicy(req))) return unauthorizedResponse();
  return new Response(null, { status: 200 });
}

/** 设置页沙盒用的调用者：本人身份，幽灵审阅 + 全部权限域（预览不受某个令牌的授权范围限制） */
export function sandboxCaller(userId: string): McpCaller {
  return callerFromAuth(
    { tokenId: "", userId, tokenName: "", executionMode: "ghost_review", scopes: [...TOKEN_SCOPES] },
    "sandbox",
  );
}
