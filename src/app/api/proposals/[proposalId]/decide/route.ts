import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { decideProposal } from "@/lib/proposals/service";
import { AppError, ForbiddenError } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  action: z.enum(["commit", "reject", "rollback"]),
  channel: z.enum(["board_ghost", "group_chat", "feishu_card", "mcp_sandbox"]),
});

type Ctx = { params: Promise<{ proposalId: string }> };

export async function POST(req: Request, ctx: Ctx) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  const { proposalId } = await ctx.params;
  if (!z.uuid().safeParse(proposalId).success) {
    return NextResponse.json({ error: "提案不存在" }, { status: 404 });
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "请求格式无效" }, { status: 400 });
  }
  try {
    const data = await decideProposal(session.user.id, proposalId, parsed.data);
    return NextResponse.json(data);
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
    console.error("[POST /api/proposals/[proposalId]/decide]", error);
    return NextResponse.json({ error: "服务器错误，请重试" }, { status: 500 });
  }
}
