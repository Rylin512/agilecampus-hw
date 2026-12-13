import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/webhooks/feishu/card-action
 *
 * 飞书卡片交互回调（预留）。当前只完成 URL 校验与确认回执；卡片点「采纳 /
 * 驳回」的生产接入需要签名校验与操作人映射，待飞书应用凭据配置后再启用。
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as
    | { challenge?: string; type?: string; action?: unknown }
    | null;
  if (body?.challenge) return NextResponse.json({ challenge: body.challenge });
  return NextResponse.json({ ok: true, pending: true });
}
