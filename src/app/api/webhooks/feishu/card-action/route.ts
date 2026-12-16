import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { aiProposals } from "@/db/schema";
import { mapAgentError } from "@/lib/agent-auth";
import { decideProposal } from "@/lib/proposals/service";
import type { ProposalView } from "@/lib/proposals/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cardActionPayloadSchema = z.object({
  proposalId: z.string().uuid(),
  decision: z.enum(["commit", "reject"]),
});

function safeTokenEqual(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

function extractVerificationToken(body: Record<string, unknown>): string | null {
  if (typeof body.token === "string" && body.token.trim()) {
    return body.token.trim();
  }
  const header = body.header as Record<string, unknown> | undefined;
  if (header && typeof header.token === "string" && header.token.trim()) {
    return header.token.trim();
  }
  return null;
}

function parseActionValue(raw: unknown): unknown {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw;
}

function extractCardDecision(body: Record<string, unknown>): unknown {
  // 飞书卡片回调 v1: body.action.value
  const v1Action = body.action as Record<string, unknown> | undefined;
  if (v1Action && v1Action.value !== undefined) {
    return parseActionValue(v1Action.value);
  }
  // 飞书卡片回调 v2: body.event.action.value
  const event = body.event as Record<string, unknown> | undefined;
  const v2Action = event?.action as Record<string, unknown> | undefined;
  if (v2Action && v2Action.value !== undefined) {
    return parseActionValue(v2Action.value);
  }
  // 直接扁平结构兜底
  return {
    proposalId: body.proposalId,
    decision: body.decision,
  };
}

function buildUpdatedFeishuCard(proposal: ProposalView, decision: "commit" | "reject") {
  const siteOrigin = (process.env.AGILECAMPUS_URL?.trim() || "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
  const committed = decision === "commit";
  return {
    config: { wide_screen_mode: true },
    header: {
      template: committed ? "green" : "grey",
      title: {
        tag: "plain_text",
        content: committed
          ? `已采纳并落库：${proposal.title}`
          : `已驳回提案：${proposal.title}`,
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: [
            `**所属项目**：${proposal.projectName ?? proposal.projectId}`,
            `**来源代理**：${proposal.agentLabel}`,
            `**处理结果**：${committed ? "已采纳落库" : "已驳回"}（经由飞书卡片）`,
            `**护栏体检**：${proposal.guardrailReport.scoreText}`,
          ].join("\n"),
        },
      },
      {
        tag: "action",
        actions: [
          {
            tag: "button",
            text: { tag: "plain_text", content: "查看项目看板" },
            type: "default",
            url: `${siteOrigin}/projects/${proposal.projectId}`,
          },
        ],
      },
    ],
  };
}

/**
 * POST /api/webhooks/feishu/card-action
 *
 * 飞书交互卡片审批回调：
 * - 支持开放平台 url_verification 握手（原样返回 { challenge }）；
 * - 若配置 FEISHU_VERIFICATION_TOKEN，校验请求体 token；
 * - 解析按钮回传的 proposalId 与 decision（commit / reject），调用 decideProposal(channel: "feishu_card") 并返回更新后的卡片状态 JSON。
 */
export async function POST(req: Request) {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "请求体不是合法的 JSON" }, { status: 400 });
  }

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return NextResponse.json({ error: "请求体格式无效" }, { status: 400 });
  }

  const body = rawBody as Record<string, unknown>;
  const expectedToken = process.env.FEISHU_VERIFICATION_TOKEN?.trim() ?? "";
  const providedToken = extractVerificationToken(body);

  // 1. 飞书开放平台 url_verification 握手
  if (body.type === "url_verification" || typeof body.challenge === "string") {
    if (expectedToken && providedToken && !safeTokenEqual(providedToken, expectedToken)) {
      return NextResponse.json({ error: "飞书 Verification Token 校验失败" }, { status: 401 });
    }
    if (typeof body.challenge !== "string") {
      return NextResponse.json({ error: "缺少 challenge 参数" }, { status: 400 });
    }
    return NextResponse.json({ challenge: body.challenge });
  }

  // 2. 校验 Verification Token（若已配置）
  if (expectedToken) {
    if (!providedToken || !safeTokenEqual(providedToken, expectedToken)) {
      return NextResponse.json({ error: "飞书 Verification Token 校验失败" }, { status: 401 });
    }
  }

  // 3. 解析 proposalId 与 decision
  const parsed = cardActionPayloadSchema.safeParse(extractCardDecision(body));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "卡片回调缺少有效的 proposalId 或 decision", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const { proposalId, decision } = parsed.data;

  try {
    // 4. 解析操作人上下文：优先环境变量，回退提案关联的 actorId
    let actorId = process.env.FEISHU_CARD_ACTOR_ID?.trim() || "";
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
      channel: "feishu_card",
    });

    return NextResponse.json({
      ok: true,
      toast: {
        type: "success",
        content: decision === "commit" ? "提案已采纳并落库" : "提案已驳回",
      },
      card: buildUpdatedFeishuCard(result.proposal, decision),
      proposal: result.proposal,
      committed: result.committed,
    });
  } catch (error) {
    if ((error as { code?: string }).code === "PROPOSAL_CONFLICT") {
      return NextResponse.json({ error: (error as Error).message }, { status: 409 });
    }
    return mapAgentError(error, "[POST /api/webhooks/feishu/card-action]");
  }
}
