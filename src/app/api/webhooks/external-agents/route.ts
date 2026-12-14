import { NextResponse } from "next/server";
import { z } from "zod";
import {
  authenticateBearerWithPolicy,
  mapAgentError,
  unauthorized,
} from "@/lib/agent-auth";
import { verifyWebhookSignature } from "@/lib/proposals/outbound-webhook";
import { decideProposal, submitProposal } from "@/lib/proposals/service";
import type { ProposalOperation, TokenScope } from "@/lib/proposals/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EXTERNAL_PROVIDERS = [
  "grok_bot",
  "openai_dots",
  "meta_muse",
  "generic",
] as const;

type ExternalProvider = (typeof EXTERNAL_PROVIDERS)[number];

const PROVIDER_AGENT_LABELS: Record<ExternalProvider, string> = {
  grok_bot: "Grok Bot via Webhook",
  openai_dots: "OpenAI Dots via Webhook",
  meta_muse: "Meta Muse via Webhook",
  generic: "External Bot via Webhook",
};

const dateStringSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const statusSchema = z.enum(["todo", "doing", "done"]);
const prioritySchema = z.enum(["low", "medium", "high"]);

const proposalOperationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create_task"),
    title: z.string().min(1).max(200),
    description: z.string().max(4000).nullable().optional(),
    status: statusSchema.optional(),
    priority: prioritySchema.optional(),
    startDate: dateStringSchema.nullable().optional(),
    dueDate: dateStringSchema.nullable().optional(),
    assigneeId: z.string().uuid().nullable().optional(),
    assigneeName: z.string().max(120).nullable().optional(),
    milestoneId: z.string().uuid().nullable().optional(),
  }),
  z.object({
    kind: z.literal("update_task"),
    taskId: z.string().uuid(),
    taskTitle: z.string().min(1).max(200),
    expectedUpdatedAt: z.string().nullable().optional(),
    before: z
      .object({
        status: z.string().optional(),
        dueDate: z.string().nullable().optional(),
        startDate: z.string().nullable().optional(),
        assigneeId: z.string().nullable().optional(),
        assigneeName: z.string().nullable().optional(),
        priority: z.string().optional(),
      })
      .optional(),
    patch: z
      .object({
        title: z.string().min(1).max(200).optional(),
        description: z.string().max(4000).nullable().optional(),
        status: statusSchema.optional(),
        priority: prioritySchema.optional(),
        startDate: dateStringSchema.nullable().optional(),
        dueDate: dateStringSchema.nullable().optional(),
        assigneeId: z.string().uuid().nullable().optional(),
        assigneeName: z.string().max(120).nullable().optional(),
        milestoneId: z.string().uuid().nullable().optional(),
        completionNote: z.string().max(20000).nullable().optional(),
      })
      .refine((patch) => Object.keys(patch).length > 0, {
        message: "patch 至少包含一个修改字段",
      }),
  }),
  z.object({
    kind: z.literal("create_subtask"),
    parentTaskId: z.string().uuid(),
    parentTaskTitle: z.string().max(200).optional(),
    title: z.string().min(1).max(200),
    priority: prioritySchema.optional(),
    dueDate: dateStringSchema.nullable().optional(),
    assigneeId: z.string().uuid().nullable().optional(),
    assigneeName: z.string().max(120).nullable().optional(),
  }),
  z.object({
    kind: z.literal("edit_links"),
    predecessorId: z.string().uuid(),
    predecessorTitle: z.string().max(200).optional(),
    add: z.array(z.string().uuid()),
    remove: z.array(z.string().uuid()),
  }),
  z.object({
    kind: z.literal("end_resource"),
    usageId: z.string().uuid(),
    resourceName: z.string().min(1).max(200),
  }),
]);

const proposeBodySchema = z.object({
  action: z.literal("propose"),
  provider: z.enum(EXTERNAL_PROVIDERS).default("generic"),
  projectId: z.string().uuid().optional(),
  triggerTaskId: z.string().uuid().nullable().optional(),
  groupId: z.string().uuid().nullable().optional(),
  triggerEvent: z.string().min(1).max(80).default("external_webhook.propose"),
  title: z.string().min(1).max(120),
  reasoning: z.string().max(2000).default(""),
  operations: z.array(proposalOperationSchema).min(1).max(10),
});

const decideBodySchema = z.object({
  action: z.literal("decide"),
  provider: z.enum(EXTERNAL_PROVIDERS).default("generic"),
  proposalId: z.string().uuid(),
  decision: z.enum(["commit", "reject"]),
});

const webhookBodySchema = z.discriminatedUnion("action", [
  proposeBodySchema,
  decideBodySchema,
]);

function requiredScopesForOperations(
  operations: ProposalOperation[],
): TokenScope[] {
  const needed = new Set<TokenScope>();
  for (const op of operations) {
    if (op.kind === "end_resource") {
      needed.add("resource:write");
    } else if (op.kind === "create_skill_draft") {
      needed.add("library:write");
    } else {
      needed.add("task:write");
    }
  }
  return [...needed];
}

function hasDecisionWriteScope(scopes: readonly TokenScope[]): boolean {
  return (
    scopes.includes("task:write") ||
    scopes.includes("resource:write") ||
    scopes.includes("library:write")
  );
}

/**
 * GET /api/webhooks/external-agents
 * 返回标准自描述协议 JSON，便于外部自治 Agent（Grok Bot / OpenAI Dots / Meta Muse）与评审快速对接。
 */
export async function GET() {
  return NextResponse.json({
    protocol: "agilecampus.external-agent-webhook.v1",
    name: "AgileCampus External Autonomous Agent Bidirectional Webhook",
    description:
      "面向 Grok Bot、OpenAI Dots、Meta Muse 等外部全天候智能体的双向 Webhook 协议。所有写操作强制经由 6 维防幻觉护栏进入幽灵看板待人工拍板，不绕过护栏直写业务表。",
    endpoint: "/api/webhooks/external-agents",
    providers: EXTERNAL_PROVIDERS.map((id) => ({
      id,
      agentLabel: PROVIDER_AGENT_LABELS[id],
    })),
    authentication: {
      bearer: {
        header: "Authorization",
        format: "Bearer <PAT>",
        required: true,
        description: "复用个人访问令牌（Personal API Token）及令牌权限域治理策略。",
      },
      hmac: {
        header: "X-AgileCampus-Signature",
        algorithm: "HMAC-SHA256",
        format: "sha256=<hex>",
        required: false,
        description:
          "当服务端配置了 EXTERNAL_AGENT_WEBHOOK_SECRET 且请求头携带 X-AgileCampus-Signature 时，同步校验原始请求体的 HMAC-SHA256 签名。",
      },
    },
    inbound: {
      actions: ["propose", "decide"],
      examples: {
        propose: {
          action: "propose",
          provider: "grok_bot",
          projectId: "<PROJECT_UUID>",
          title: "补充接口压测与降级预案任务",
          reasoning: "夜间巡检发现关键链路尚未覆盖压测用例，建议在幽灵看板新增待审任务。",
          operations: [
            {
              kind: "create_task",
              title: "编写核心链路压测脚本并记录基线",
              priority: "high",
              dueDate: "2026-12-20",
            },
          ],
        },
        decide: {
          action: "decide",
          provider: "openai_dots",
          proposalId: "<PROPOSAL_UUID>",
          decision: "commit",
        },
      },
    },
    outbound: {
      events: ["proposal.created", "proposal.decided"],
      headers: [
        "X-AgileCampus-Event",
        "X-AgileCampus-Timestamp",
        "X-AgileCampus-Signature",
      ],
      env: {
        url: "EXTERNAL_AGENT_WEBHOOK_URL",
        secret: "EXTERNAL_AGENT_WEBHOOK_SECRET",
      },
      timeoutMs: 3000,
    },
  });
}

/**
 * POST /api/webhooks/external-agents
 * 外部自治 Bot 入站 Webhook：支持提案提交（propose）与审批回调（decide）。
 */
export async function POST(req: Request) {
  const policy = await authenticateBearerWithPolicy(req);
  if (!policy) return unauthorized();

  const rawBody = await req.text();
  const webhookSecret = process.env.EXTERNAL_AGENT_WEBHOOK_SECRET?.trim();
  const signatureHeader = req.headers.get("x-agilecampus-signature");
  if (webhookSecret && signatureHeader !== null) {
    if (!verifyWebhookSignature(rawBody, signatureHeader, webhookSecret)) {
      return NextResponse.json(
        { error: "Webhook 签名校验失败" },
        { status: 401 },
      );
    }
  }

  let jsonBody: unknown;
  try {
    jsonBody = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "请求体不是合法的 JSON" }, { status: 400 });
  }

  const parsed = webhookBodySchema.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "请求格式无效", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const data = parsed.data;

  try {
    if (data.action === "propose") {
      const operations: ProposalOperation[] = data.operations;
      const missingScopes = requiredScopesForOperations(operations).filter(
        (scope) => !policy.scopes.includes(scope),
      );
      if (missingScopes.length > 0) {
        return NextResponse.json(
          { error: `令牌缺少所需权限域：${missingScopes.join("、")}` },
          { status: 403 },
        );
      }

      const proposal = await submitProposal({
        actorId: policy.userId,
        projectId: data.projectId,
        triggerTaskId: data.triggerTaskId ?? null,
        groupId: data.groupId,
        source: "mcp_external",
        agentLabel: PROVIDER_AGENT_LABELS[data.provider],
        triggerEvent: data.triggerEvent,
        title: data.title,
        reasoning: data.reasoning,
        operations,
      });

      return NextResponse.json(
        {
          ok: true,
          action: "propose",
          provider: data.provider,
          proposal,
        },
        { status: 201 },
      );
    }

    if (!hasDecisionWriteScope(policy.scopes)) {
      return NextResponse.json(
        { error: "当前令牌为只读权限，无法执行审批回调" },
        { status: 403 },
      );
    }

    const result = await decideProposal(policy.userId, data.proposalId, {
      action: data.decision,
      channel: "mcp_sandbox",
    });

    return NextResponse.json({
      ok: true,
      action: "decide",
      provider: data.provider,
      ...result,
    });
  } catch (error) {
    if ((error as { code?: string }).code === "PROPOSAL_CONFLICT") {
      return NextResponse.json(
        { error: (error as Error).message },
        { status: 409 },
      );
    }
    return mapAgentError(error, "[POST /api/webhooks/external-agents]");
  }
}
