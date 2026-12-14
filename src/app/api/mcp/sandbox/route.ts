import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/documents/http";
import { AppError, ForbiddenError } from "@/lib/errors";
import { parseCallMeta, RpcError, runToolCall, sandboxCaller } from "@/lib/mcp/server";
import type { ProposalView } from "@/lib/proposals/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 幽灵试跑沙盒：登录用户在设置页里以本人身份试一次工具调用，看它会变成什么样的提案。
 *
 * 身份只认 session —— 浏览器里没有令牌，也不接受请求体里的任何身份字段。
 * 调用与 MCP tools/call 同形（name + arguments + _meta），另接受 { action, input } 的平台动作写法。
 * 一律按幽灵审阅执行：写动作只落一条 pending 提案、不动业务数据；只读动作照常执行并返回数据。
 */
const schema = z
  .object({
    name: z.string().trim().min(1).optional(),
    action: z.string().trim().min(1).optional(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    input: z.unknown().optional(),
    _meta: z.unknown().optional(),
  })
  .refine((body) => Boolean(body.name ?? body.action), { message: "请指定要试跑的工具" });

export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    assertSameOrigin(req);
  } catch {
    return NextResponse.json({ error: "跨站请求被拒绝" }, { status: 403 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  }

  const args = parsed.data.arguments ?? parsed.data.input;
  if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) {
    return NextResponse.json({ error: "arguments 须为对象" }, { status: 400 });
  }

  try {
    const outcome = await runToolCall(
      sandboxCaller(session.user.id),
      // 平台动作写法里的点号在这里换成工具名的双下划线
      (parsed.data.name ?? parsed.data.action ?? "").replace(/\./g, "__"),
      (args as Record<string, unknown> | undefined) ?? {},
      parseCallMeta(parsed.data._meta),
    );
    if (outcome.kind === "denied") {
      return NextResponse.json({ error: outcome.message }, { status: 400 });
    }
    const body: { proposal: ProposalView | null; data?: unknown } =
      outcome.kind === "proposal" ? { proposal: outcome.proposal } : { proposal: null, data: outcome.data };
    return NextResponse.json(body);
  } catch (e) {
    if (e instanceof ForbiddenError) return NextResponse.json({ error: e.message }, { status: 403 });
    if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: 400 });
    // 未知工具等协议层参数错误：这里没有 JSON-RPC 信封可包，同样按 400 回
    if (e instanceof RpcError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error("[POST /api/mcp/sandbox]", e);
    return NextResponse.json({ error: "服务器错误，请重试" }, { status: 500 });
  }
}
