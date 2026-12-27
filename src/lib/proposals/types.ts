/**
 * 第 0 阶段公共契约（冻结只读）：TOP 1 自治守望 + TOP 2 原生 MCP + TOP 6 群聊听诊。
 *
 * ============================================================================
 * 【关键约定：无显式 groupId 时，项目 / 团队 ↔ 站内群聊（dm_groups）的匹配规则】
 * ============================================================================
 * 经核查 `src/db/schema.ts`，`dm_groups` 仅有 `{ id, name, ownerId, createdAt }`，
 * 与 `teams` / `projects` 无外键关联；成员通过 `dm_group_members(groupId, userId)`
 * 和 `team_members(teamId, userId)` 间接关联。为杜绝 A（后端）与 C（前端）联调时
 * 群聊确认卡查空，三方统一遵守以下三条确定性规则：
 *
 * 1. 写侧路由（创建 bot_watch / mcp_external 提案未传 groupId 时）：
 *    - 查目标项目所属团队 `project.teamId` 的全部成员集合 T；
 *    - 在 `actorId` 加入的所有群聊中按优先级择一写入 `ai_proposals.groupId`：
 *      (a) 群名包含 `project.name` 或 `team.name`（不区分大小写）；
 *      (b) 群成员与团队成员集合 T 重合人数最多（平局取最近创建的群）；
 *      (c) 若 `actorId` 尚未加入任何群聊，则 `groupId = null`（提案仍在看板幽灵层可见）。
 *
 * 2. 读侧兜底（`GET /api/groups/[groupId]/proposals` 合并返回，保证不查空）：
 *    - 第一部分：直接命中 `ai_proposals.groupId = groupId` 的全部提案（含 TOP 6 气泡听诊条）；
 *    - 第二部分（兜底合并）：查该群成员与当前用户共同可访问的 `active` 项目集合 P
 *      （群内至少 1 人属于项目所属团队，且当前用户对该项目有访问权；若为单人演示群则取
 *      当前用户的全部 `active` 项目），将 `projectId ∈ P` 且 `groupId IS NULL` 且
 *      `status = 'pending'` 的待拍板提案一并合并返回，按 `createdAt` 降序去重。
 *
 * 3. TOP 6 逆向归属（群聊消息触发 chat_ambient 未指定 projectId 时）：
 *    - 从 `actorId` 有写权的 `active` 项目中按优先级匹配 1 个目标项目：
 *      (a) 群名或消息文本中出现过的项目名；
 *      (b) 项目团队成员与当前群成员重合人数最多的项目；
 *      (c) 兜底取 `actorId` 最近创建的 1 个 `active` 项目。
 *
 * ============================================================================
 * 【冻结的 HTTP / SSE 路由契约】
 * ============================================================================
 * - GET  /api/projects/[projectId]/proposals  -> { proposals: ProposalView[] }
 * - GET  /api/projects/[projectId]/events     -> text/event-stream (ProjectSseEvent)
 * - GET  /api/groups/[groupId]/proposals      -> { proposals: ProposalView[] }
 * - POST /api/proposals/[proposalId]/decide   -> body: DecideProposalInput
 *                                                resp: DecideProposalResponse
 * - POST /api/mcp                             -> MCP Streamable HTTP JSON-RPC 2.0 (Bearer PAT)
 * - POST /api/mcp/sandbox                     -> Session 鉴权幽灵试跑沙盒 -> { proposal: ProposalView }
 * - POST /api/webhooks/feishu/card-action     -> 飞书卡片交互回调（预留）
 */

export type ProposalSource = "bot_watch" | "mcp_external" | "chat_ambient";

export type ProposalStatus =
  | "pending"
  | "committed"
  | "rejected"
  | "rolled_back"
  | "expired";

export type PanguAuditStatus = "pending" | "approved" | "flagged" | "skipped";

export type ProposalDecideChannel =
  | "board_ghost"
  | "group_chat"
  | "feishu_card"
  | "mcp_sandbox";

export type ProposalDecideAction = "commit" | "reject" | "rollback";

/** 草案态新建任务的子任务占位父 ID：落库时自动绑定同批次新建的父任务 */
export const DRAFT_PARENT_TASK_ID = "__draft_parent__";

export type GuardrailCheckKey =
  | "entity"
  | "dag"
  | "dates"
  | "version"
  | "workload"
  | "permission";

export type GuardrailStatus = "pass" | "warn" | "fail";

export interface GuardrailCheckItem {
  key: GuardrailCheckKey;
  label: string;
  status: GuardrailStatus;
  detail: string;
}

export interface GuardrailReport {
  /** 是否允许一键安全落库（无 fail 项为 true；warn 允许拍板但高亮提示） */
  passed: boolean;
  /** 徽章短文案，如 "6/6 硬约束通过" 或 "5/6 通过 · 1 项预警" */
  scoreText: string;
  checks: GuardrailCheckItem[];
}

/** 提案中可执行的原子变更操作（与 src/lib/agent/commit.ts 及 platform-actions 对齐） */
export type ProposalOperation =
  | {
      kind: "update_task";
      taskId: string;
      taskTitle: string;
      /** 乐观锁基线（任务原 updatedAt ISO）；可选，用于版本防脏写校验 */
      expectedUpdatedAt?: string | null;
      /** 用于前端幽灵卡展示 before → after diff */
      before?: {
        status?: string;
        dueDate?: string | null;
        startDate?: string | null;
        assigneeId?: string | null;
        assigneeName?: string | null;
        priority?: string;
      };
      patch: {
        title?: string;
        description?: string | null;
        status?: "todo" | "doing" | "done";
        priority?: "low" | "medium" | "high";
        startDate?: string | null;
        dueDate?: string | null;
        assigneeId?: string | null;
        assigneeName?: string | null;
        milestoneId?: string | null;
        completionNote?: string | null;
      };
    }
  | {
      kind: "create_task";
      title: string;
      description?: string | null;
      status?: "todo" | "doing" | "done";
      priority?: "low" | "medium" | "high";
      startDate?: string | null;
      dueDate?: string | null;
      assigneeId?: string | null;
      assigneeName?: string | null;
      milestoneId?: string | null;
    }
  | {
      kind: "create_subtask";
      parentTaskId: string;
      parentTaskTitle?: string;
      title: string;
      priority?: "low" | "medium" | "high";
      dueDate?: string | null;
      assigneeId?: string | null;
      assigneeName?: string | null;
    }
  | {
      kind: "edit_links";
      predecessorId: string;
      predecessorTitle?: string;
      add: string[];
      remove: string[];
    }
  | {
      kind: "end_resource";
      usageId: string;
      resourceName: string;
    }
  | {
      kind: "upload_attachment";
      taskId: string;
      taskTitle?: string;
      filename: string;
      mimeType?: string | null;
      size?: number;
      /** 预存或 base64 内容键，落库时交由 attachment 服务持久化 */
      contentBase64?: string;
    }
  | {
      /** P1 预留：TOP 6 群聊隐性知识 / Skill 自动沉淀 */
      kind: "create_skill_draft";
      name: string;
      description: string;
      instructions: string;
    };

/** 落库前受影响任务快照（用于 30 秒一键时空回滚） */
export interface ProposalBeforeSnapshot {
  capturedAt: string;
  tasks: Array<{
    id: string;
    title: string;
    status: "todo" | "doing" | "done";
    priority: "low" | "medium" | "high";
    startDate: string | null;
    dueDate: string | null;
    assigneeId: string | null;
    milestoneId: string | null;
    completionNote: string | null;
  }>;
  createdTaskIds?: string[];
  createdSkillIds?: string[];
  skillFileWrites?: Array<{
    itemId: string;
    rollbackToVersion: number;
    appendedVersion: number;
  }>;
}

/** 服务端返回、SSE 推送与前端渲染统一消费的提案视图对象 */
export interface ProposalView {
  id: string;
  projectId: string;
  projectName?: string;
  /** 含 create_skill_draft 时的团队资源库归档目标路径（如「项目 Skill / 团队-项目-SKILL.md」） */
  skillArchiveTarget?: string | null;
  groupId: string | null;
  sourceMessageId: string | null;
  source: ProposalSource;
  agentLabel: string;
  triggerEvent: string;
  triggerTaskId: string | null;
  actorId: string;
  actorName?: string;
  status: ProposalStatus;
  title: string;
  reasoning: string;
  panguAuditStatus: PanguAuditStatus;
  panguAuditNote: string | null;
  operations: ProposalOperation[];
  /** 是否已被人工编辑过（存在 AI 原始方案备份，支持一键恢复默认方案） */
  hasManualEdits?: boolean;
  beforeSnapshot: ProposalBeforeSnapshot | null;
  guardrailReport: GuardrailReport;
  decidedById: string | null;
  decidedByName?: string | null;
  decidedChannel: ProposalDecideChannel | null;
  decidedAt: string | null;
  createdAt: string;
}

/**
 * 统一提交提案入参（供成员 B `/api/mcp`、`/api/mcp/sandbox` 与成员 A 内部守护/听诊调用）。
 *
 * 兼容外部 MCP 工具仅传 `taskId`（未传 `projectId`）的场景：
 * `projectId`、`triggerTaskId` 或 `operations` 中任意 `taskId`/`parentTaskId` 至少提供其一，
 * 桥接层/服务层自动反查任务所属 `projectId`。
 */
export interface SubmitProposalInput {
  actorId: string;
  projectId?: string;
  triggerTaskId?: string | null;
  groupId?: string | null;
  sourceMessageId?: string | null;
  source: ProposalSource;
  agentLabel: string;
  triggerEvent: string;
  title: string;
  reasoning?: string;
  operations: ProposalOperation[];
  /** 可选：调用方已预算的护栏报告；缺省由成员 A 守护引擎自动计算 6 维体检 */
  guardrailReport?: GuardrailReport;
  /** 可选：初始盘古复核状态；mcp_external 默认为 pending 并异步唤醒盘古复核 */
  panguAuditStatus?: PanguAuditStatus;
  panguAuditNote?: string | null;
}

export interface DecideProposalInput {
  action: ProposalDecideAction;
  channel: ProposalDecideChannel;
}

export interface DecideProposalResponse {
  proposal: ProposalView;
  committed?: number;
  conflicts?: string[];
}

export type ProjectSseEvent =
  | { type: "proposal.created"; proposal: ProposalView }
  | { type: "proposal.updated"; proposal: ProposalView }
  | { type: "proposal.decided"; proposal: ProposalView }
  | { type: "ping"; ts: number };

/** Personal API Token 治理策略类型（与 src/db/schema.ts api_tokens 新增列对齐） */
export type TokenExecutionMode = "ghost_review" | "direct";

export const TOKEN_SCOPES = [
  "read",
  "task:write",
  "resource:write",
  "library:write",
  "destructive",
] as const;

export type TokenScope = (typeof TOKEN_SCOPES)[number];

export const DEFAULT_TOKEN_SCOPES: TokenScope[] = [
  "read",
  "task:write",
  "resource:write",
  "library:write",
];
