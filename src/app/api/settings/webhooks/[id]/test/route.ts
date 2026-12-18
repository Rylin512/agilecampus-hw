import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/documents/http";
import { testUserWebhookSubscription } from "@/lib/proposals/webhook-subscriptions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const uuidSchema = z.string().uuid();

/**
 * POST /api/settings/webhooks/[id]/test
 * 立即向当前登录用户本人的该条订阅发送「AgileCampus 通道连通测试卡片」，
 * 同步返回发送结果并更新 lastStatus / lastError / lastDeliveredAt。
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }

  try {
    assertSameOrigin(req);
  } catch {
    return NextResponse.json({ error: "跨站请求被拒绝" }, { status: 403 });
  }

  const { id } = await context.params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: "无效的订阅 ID" }, { status: 400 });
  }

  const result = await testUserWebhookSubscription(userId, id);
  if (!result) {
    return NextResponse.json({ error: "订阅不存在或无权操作" }, { status: 404 });
  }

  return NextResponse.json({
    ok: result.delivery.ok,
    status: result.delivery.status ?? null,
    error: result.delivery.error ?? null,
    subscription: result.subscription,
  });
}
