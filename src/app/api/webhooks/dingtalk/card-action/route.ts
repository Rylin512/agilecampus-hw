import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { aiProposals } from "@/db/schema";
import { mapAgentError } from "@/lib/agent-auth";
import { verifyDingtalkSignature } from "@/lib/proposals/channel-adapters";
import { decideProposal } from "@/lib/proposals/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dingtalkDecisionSchema = z.object({
  proposalId: z.string().uuid(),
  decision: z.enum(["commit", "reject"]),
});

function parseMaybeJson(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function extractDingtalkDecision(body: Record<string, unknown>): unknown {
  // 1. 直接扁平字段
  if (body.proposalId !== undefined || body.decision !== undefined) {
    return { proposalId: body.proposalId, decision: body.decision };
  }
  // 2. 钉钉互动卡片回调嵌套字段（content.cardPrivateData.params / actionValue / value）
  const content = parseMaybeJson(body.content);
  const cardPrivate = parseMaybeJson(content?.cardPrivateData);
  const params = parseMaybeJson(cardPrivate?.params);
  if (params && (params.proposalId !== undefined || params.decision !== undefined)) {
    return params;
  }
  const actionValue = parseMaybeJson(body.actionValue ?? body.value);
  if (actionValue) {
    return actionValue;
  }
  return {};
}

/**
 * POST /api/webhooks/dingtalk/card-action
 *
 * 钉钉卡片 / 机器人审批回调：
 * - 若配置 DINGTALK_CALLBACK_SECRET（或回退 DINGTALK_WEBHOOK_SECRET），校验请求头或查询参数中的 timestamp 与 HMAC-SHA256 签名；
 * - 解析 proposalId 与 decision（commit / reject），调用 decideProposal() 完成落库或驳回。
 */
export async function POST(req: Request) {
  const secret =
    process.env.DINGTALK_CALLBACK_SECRET?.trim() ||
    process.env.DINGTALK_WEBHOOK_SECRET?.trim() ||
    "";

  if (secret) {
    const url = new URL(req.url);
    const timestamp =
      req.headers.get("timestamp") ??
      req.headers.get("x-dingtalk-timestamp") ??
      url.searchParams.get("timestamp");
    const sign =
      req.headers.get("sign") ??
      req.headers.get("x-dingtalk-signature") ??
      url.searchParams.get("sign");

    if (!verifyDingtalkSignature(timestamp, sign, secret)) {
      return NextResponse.json({ error: "钉钉回调签名校验失败" }, { status: 401 });
    }
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "请求体不是合法的 JSON" }, { status: 400 });
  }

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return NextResponse.json({ error: "请求体格式无效" }, { status: 400 });
  }

  const parsed = dingtalkDecisionSchema.safeParse(
    extractDingtalkDecision(rawBody as Record<string, unknown>),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: "回调缺少有效的 proposalId 或 decision", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const { proposalId, decision } = parsed.data;

  try {
    let actorId = process.env.DINGTALK_CALLBACK_ACTOR_ID?.trim() || "";
    if (!actorId) {
      const [proposalRow] = await db
        .select({ actorId: aiProposals.actorId })
        .from(aiProposals)
        .where(eq(aiProposals.id, proposalId));
      if (!proposalRow) {
        return NextResponse.json({ error: "提案不存在" }, { status: 404 });
      }
      actorId = proposalRow.actorId;
    }

    const result = await decideProposal(actorId, proposalId, {
      action: decision,
      channel: "mcp_sandbox",
    });

    return NextResponse.json({
      ok: true,
      channel: "dingtalk",
      decision,
      proposal: result.proposal,
      committed: result.committed,
    });
  } catch (error) {
    if ((error as { code?: string }).code === "PROPOSAL_CONFLICT") {
      return NextResponse.json({ error: (error as Error).message }, { status: 409 });
    }
    return mapAgentError(error, "[POST /api/webhooks/dingtalk/card-action]");
  }
}
