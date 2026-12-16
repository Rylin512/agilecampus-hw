import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/documents/http";
import {
  deleteUserWebhookSubscription,
  SUBSCRIPTION_CHANNELS,
  SUBSCRIPTION_EVENTS,
  updateUserWebhookSubscription,
  validateWebhookUrl,
} from "@/lib/proposals/webhook-subscriptions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const uuidSchema = z.string().uuid();

const updateSubscriptionSchema = z.object({
  name: z.string().trim().min(1, "订阅名称不能为空").max(80).optional(),
  channel: z.enum(SUBSCRIPTION_CHANNELS).optional(),
  webhookUrl: z.string().trim().min(1).max(2000).optional(),
  secret: z.string().trim().max(500).optional(),
  events: z.array(z.enum(SUBSCRIPTION_EVENTS)).min(1, "请至少保留一个接收事件").optional(),
  enabled: z.boolean().optional(),
});

/**
 * PATCH /api/settings/webhooks/[id]
 * 仅允许本人修改订阅（启用/停用、改名、改事件、可选更新密钥；密钥留空不覆盖原密钥）。
 */
export async function PATCH(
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

  const parsed = updateSubscriptionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "请求参数无效" },
      { status: 400 },
    );
  }

  let validatedUrl: string | undefined;
  if (parsed.data.webhookUrl !== undefined) {
    const urlCheck = validateWebhookUrl(parsed.data.webhookUrl);
    if (!urlCheck.ok) {
      return NextResponse.json({ error: urlCheck.error }, { status: 400 });
    }
    validatedUrl = urlCheck.url;
  }

  const subscription = await updateUserWebhookSubscription(userId, id, {
    name: parsed.data.name,
    channel: parsed.data.channel,
    webhookUrl: validatedUrl,
    secret: parsed.data.secret,
    events: parsed.data.events,
    enabled: parsed.data.enabled,
  });

  if (!subscription) {
    return NextResponse.json({ error: "订阅不存在或无权操作" }, { status: 404 });
  }

  return NextResponse.json({ subscription });
}

/**
 * DELETE /api/settings/webhooks/[id]
 * 仅允许本人删除订阅。
 */
export async function DELETE(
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

  const deleted = await deleteUserWebhookSubscription(userId, id);
  if (!deleted) {
    return NextResponse.json({ error: "订阅不存在或无权操作" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, id });
}
