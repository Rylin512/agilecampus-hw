import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { listGroupProposals } from "@/lib/proposals/service";
import { mapAgentError } from "@/lib/agent-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ groupId: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  const { groupId } = await ctx.params;
  if (!z.uuid().safeParse(groupId).success) {
    return NextResponse.json({ error: "群聊不存在" }, { status: 404 });
  }
  try {
    const proposals = await listGroupProposals(session.user.id, groupId);
    return NextResponse.json({ proposals });
  } catch (error) {
    return mapAgentError(error, "[GET /api/groups/[groupId]/proposals]");
  }
}
