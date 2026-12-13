import type { ProposalView } from "./types";

/**
 * 第 0 阶段标准 Mock 提案夹具：覆盖 TOP 1 / TOP 2 / TOP 6 三类来源。
 *
 * 供成员 C 在后端未合入前通过 `?demoGhosts=1` 独立完成幽灵看板、护栏盾牌弹窗、
 * 群聊交互卡与气泡挂载条的 100% 视觉与交互验收，也可作为答辩现场的应急预览夹具。
 */

const DEMO_PROJECT_ID = "00000000-0000-4000-8000-000000000101";
const DEMO_GROUP_ID = "00000000-0000-4000-8000-000000000201";
const DEMO_ACTOR_ID = "00000000-0000-4000-8000-000000000301";
const DEMO_TASK_A_ID = "00000000-0000-4000-8000-000000000401";
const DEMO_TASK_B_ID = "00000000-0000-4000-8000-000000000402";
const DEMO_MESSAGE_ID = "00000000-0000-4000-8000-000000000501";

/** TOP 1：盘古自治守望 Bot —— 拦截延期风险并投射救火幽灵方案 */
export const MOCK_PROPOSAL_BOT_WATCH: ProposalView = {
  id: "11111111-1111-4111-8111-111111111001",
  projectId: DEMO_PROJECT_ID,
  projectName: "昇腾大模型科研协作平台",
  groupId: DEMO_GROUP_ID,
  sourceMessageId: null,
  source: "bot_watch",
  agentLabel: "华为云盘古守望 Bot",
  triggerEvent: "task.delayed",
  triggerTaskId: DEMO_TASK_A_ID,
  actorId: DEMO_ACTOR_ID,
  actorName: "张同学",
  status: "pending",
  title: "检测到「模型精度调优」延期 3 天，已生成下游顺延与并行拆解救火方案",
  reasoning:
    "「模型精度调优」截止日延后将阻塞后置任务「接口联调与压测」并逼近中期答辩节点。盘古综合成员排课背景，建议拆出可并行的「Mock 压测脚本编写」子任务指派给当前低负载的李同学，以保住里程碑死线。",
  panguAuditStatus: "approved",
  panguAuditNote: "华为云盘古 openpangu-2.1-pro 已完成关键路径影响推演，建议采纳。",
  operations: [
    {
      kind: "update_task",
      taskId: DEMO_TASK_B_ID,
      taskTitle: "接口联调与压测",
      before: {
        status: "todo",
        dueDate: "2026-12-18",
        assigneeName: "张同学",
        priority: "medium",
      },
      patch: {
        dueDate: "2026-12-20",
        priority: "high",
      },
    },
    {
      kind: "create_subtask",
      parentTaskId: DEMO_TASK_B_ID,
      parentTaskTitle: "接口联调与压测",
      title: "提前编写 Mock 数据与并发压测脚本（并行抢工期）",
      priority: "high",
      dueDate: "2026-12-17",
      assigneeName: "李同学",
    },
  ],
  beforeSnapshot: null,
  guardrailReport: {
    passed: true,
    scoreText: "5/6 通过 · 1 项负载预警",
    checks: [
      { key: "entity", label: "实体存在性", status: "pass", detail: "全部任务与成员 UUID 实库核验存在" },
      { key: "dag", label: "依赖成环检测", status: "pass", detail: "后置依赖图无环且严格同级" },
      { key: "dates", label: "时间窗与因果", status: "pass", detail: "顺延后仍在项目结束日期与中期里程碑之内" },
      { key: "version", label: "乐观锁防脏写", status: "pass", detail: "目标任务版本号与快照完全一致" },
      {
        key: "workload",
        label: "成员负载均衡",
        status: "warn",
        detail: "张同学当前并发任务较多（4 项），已自动将新增子任务分流给李同学",
      },
      { key: "permission", label: "权限边界校验", status: "pass", detail: "所有写动作均在项目写权限范围内" },
    ],
  },
  decidedById: null,
  decidedByName: null,
  decidedChannel: null,
  decidedAt: null,
  createdAt: "2026-12-13T18:10:00.000Z",
};

/** TOP 2：原生 MCP 外部接入 —— Claude Code 提交实验交付并唤醒盘古二次复核 */
export const MOCK_PROPOSAL_MCP_EXTERNAL: ProposalView = {
  id: "22222222-2222-4222-8222-222222222002",
  projectId: DEMO_PROJECT_ID,
  projectName: "昇腾大模型科研协作平台",
  groupId: DEMO_GROUP_ID,
  sourceMessageId: null,
  source: "mcp_external",
  agentLabel: "Claude Code via MCP",
  triggerEvent: "mcp.task.complete",
  triggerTaskId: DEMO_TASK_A_ID,
  actorId: DEMO_ACTOR_ID,
  actorName: "王同学",
  status: "pending",
  title: "外部 Agent 提交「昇腾 910B 精度评测」完成申请并释放 GPU-01 算力",
  reasoning:
    "外部终端通过 /api/mcp（幽灵审阅模式）调用 task.complete 与 team.resource.end：已附实验报告 eval_report.md（Top-1 精度达 92.4%），等待人类在看板或群聊拍板落库。",
  panguAuditStatus: "approved",
  panguAuditNote:
    "盘古监理官已复核实验指标与任务验收要求：精度超过 90% 目标线，无子任务遗漏，且 GPU-01 释放后无冲突，推荐一键批准。",
  operations: [
    {
      kind: "update_task",
      taskId: DEMO_TASK_A_ID,
      taskTitle: "昇腾 910B 精度评测",
      before: {
        status: "doing",
        dueDate: "2026-12-16",
        assigneeName: "王同学",
        priority: "high",
      },
      patch: {
        status: "done",
        completionNote: "已完成 910B 对比实验，Top-1 精度 92.4%，评测脚本与报告已归档。",
      },
    },
    {
      kind: "end_resource",
      usageId: "00000000-0000-4000-8000-000000000601",
      resourceName: "Ascend-910B-Card0",
    },
  ],
  beforeSnapshot: null,
  guardrailReport: {
    passed: true,
    scoreText: "6/6 硬约束全部通过",
    checks: [
      { key: "entity", label: "实体存在性", status: "pass", detail: "任务与算力占用记录均真实有效" },
      { key: "dag", label: "依赖成环检测", status: "pass", detail: "不涉及依赖图变更，零成环风险" },
      { key: "dates", label: "时间窗与因果", status: "pass", detail: "早于截止日 3 天交付" },
      { key: "version", label: "乐观锁防脏写", status: "pass", detail: "任务快照版本校验一致" },
      { key: "workload", label: "成员负载均衡", status: "pass", detail: "完成后释放算力，利于团队排队" },
      { key: "permission", label: "权限边界校验", status: "pass", detail: "PAT 令牌含 task:write 与 resource:write 域" },
    ],
  },
  decidedById: null,
  decidedByName: null,
  decidedChannel: null,
  decidedAt: null,
  createdAt: "2026-12-13T18:15:00.000Z",
};

/** TOP 6：群聊潜伏听诊 Bot —— 气泡下方自动挂载「一键上看板」极简条 */
export const MOCK_PROPOSAL_CHAT_AMBIENT: ProposalView = {
  id: "33333333-3333-4333-8333-333333333003",
  projectId: DEMO_PROJECT_ID,
  projectName: "昇腾大模型科研协作平台",
  groupId: DEMO_GROUP_ID,
  sourceMessageId: DEMO_MESSAGE_ID,
  source: "chat_ambient",
  agentLabel: "盘古群聊听诊 Bot",
  triggerEvent: "chat.action_detected",
  triggerTaskId: null,
  actorId: DEMO_ACTOR_ID,
  actorName: "陈同学",
  status: "pending",
  title: "捕捉到口头分工：周四前完成「训练数据集清洗脚本」并指派给王同学",
  reasoning:
    "从群聊消息中识别出明确交付物（「数据清洗脚本」）、责任人（「王同学」）与截止时间（「本周四」），已封装为待确认建任务幽灵提案。",
  panguAuditStatus: "approved",
  panguAuditNote: "已自动查重，当前看板无同名重复任务，可直接一键上看板。",
  operations: [
    {
      kind: "create_task",
      title: "编写并验证训练数据集清洗脚本",
      description: "由群聊讨论自动提取：修复缺失值与异常样本，确保周四前可供模型评测使用。",
      status: "todo",
      priority: "medium",
      dueDate: "2026-12-17",
      assigneeName: "王同学",
    },
  ],
  beforeSnapshot: null,
  guardrailReport: {
    passed: true,
    scoreText: "6/6 硬约束全部通过",
    checks: [
      { key: "entity", label: "实体存在性", status: "pass", detail: "目标项目与责任人王同学已匹配" },
      { key: "dag", label: "依赖成环检测", status: "pass", detail: "新建独立任务，无依赖环" },
      { key: "dates", label: "时间窗与因果", status: "pass", detail: "截止日 2026-12-17 处于项目周期内" },
      { key: "version", label: "乐观锁防脏写", status: "pass", detail: "新增操作无需旧版本比对" },
      { key: "workload", label: "成员负载均衡", status: "pass", detail: "王同学当前负载处于健康区间" },
      { key: "permission", label: "权限边界校验", status: "pass", detail: "当前成员具备项目建任务权限" },
    ],
  },
  decidedById: null,
  decidedByName: null,
  decidedChannel: null,
  decidedAt: null,
  createdAt: "2026-12-13T18:18:00.000Z",
};

export const MOCK_PROPOSALS: ProposalView[] = [
  MOCK_PROPOSAL_BOT_WATCH,
  MOCK_PROPOSAL_MCP_EXTERNAL,
  MOCK_PROPOSAL_CHAT_AMBIENT,
];

/** 供成员 C `?demoGhosts=1` 将夹具重绑定到当前真实 projectId */
export function getMockProjectProposals(projectId: string): ProposalView[] {
  return MOCK_PROPOSALS.map((p) => ({ ...p, projectId }));
}

/** 供成员 C 群聊演示：将 TOP 6 听诊条精准绑定到当前群聊的某条真实消息气泡 ID */
export function getMockGroupProposals(
  groupId: string,
  anchorMessageId?: string | null,
): ProposalView[] {
  return MOCK_PROPOSALS.map((p) => ({
    ...p,
    groupId,
    sourceMessageId:
      p.source === "chat_ambient" ? (anchorMessageId ?? p.sourceMessageId) : null,
  }));
}
