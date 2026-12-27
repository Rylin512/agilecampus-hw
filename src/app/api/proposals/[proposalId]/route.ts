import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { AppError, ForbiddenError } from "@/lib/errors";
import { getProposalForUser, updateProposalDraft } from "@/lib/proposals/service";
import type { ProposalOperation } from "@/lib/proposals/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  operations: z.array(z.record(z.string(), z.unknown())).min(1).max(30).optional(),
  resetToOriginal: z.boolean().optional(),
});

type Ctx = { params: Promise<{ proposalId: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  const { proposalId } = await ctx.params;
  if (!z.uuid().safeParse(proposalId).success) {
    return NextResponse.json({ error: "提案不存在" }, { status: 404 });
  }
  try {
    const proposal = await getProposalForUser(session.user.id, proposalId);
    if (!proposal) return NextResponse.json({ error: "提案不存在" }, { status: 404 });
    return NextResponse.json({ proposal });
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    console.error("[GET /api/proposals/[proposalId]]", error);
    return NextResponse.json({ error: "服务器错误，请重试" }, { status: 500 });
  }
}

export async function PATCH(req: Request, ctx: Ctx) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  const { proposalId } = await ctx.params;
  if (!z.uuid().safeParse(proposalId).success) {
    return NextResponse.json({ error: "提案不存在" }, { status: 404 });
  }
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "请求参数无效" }, { status: 400 });
  }
  try {
    const proposal = await updateProposalDraft(session.user.id, proposalId, {
      title: parsed.data.title,
      operations: parsed.data.operations as ProposalOperation[] | undefined,
      resetToOriginal: parsed.data.resetToOriginal,
    });
    return NextResponse.json({ proposal });
  } catch (error) {
    if ((error as { code?: string }).code === "PROPOSAL_CONFLICT") {
      return NextResponse.json({ error: (error as Error).message }, { status: 409 });
    }
    if (error instanceof ForbiddenError) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    if (error instanceof AppError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[PATCH /api/proposals/[proposalId]]", error);
    return NextResponse.json({ error: "服务器错误，请重试" }, { status: 500 });
  }
}
