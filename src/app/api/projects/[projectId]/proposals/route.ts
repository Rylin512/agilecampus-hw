import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { listProjectProposals } from "@/lib/proposals/service";
import { mapAgentError } from "@/lib/agent-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ projectId: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  const { projectId } = await ctx.params;
  if (!z.uuid().safeParse(projectId).success) {
    return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  }
  try {
    const proposals = await listProjectProposals(session.user.id, projectId);
    return NextResponse.json({ proposals });
  } catch (error) {
    return mapAgentError(error, "[GET /api/projects/[projectId]/proposals]");
  }
}
