import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { assertSameOrigin } from "@/lib/documents/http";
import {
  createUserWebhookSubscription,
  DEFAULT_SUBSCRIPTION_EVENTS,
  listUserWebhookSubscriptions,
  SUBSCRIPTION_CHANNELS,
  SUBSCRIPTION_EVENTS,
  validateWebhookUrl,
} from "@/lib/proposals/webhook-subscriptions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const createSubscriptionSchema = z.object({
  name: z.string().trim().min(1, "请填写订阅名称").max(80, "订阅名称最多 80 字"),
  channel: z.enum(SUBSCRIPTION_CHANNELS),
  webhookUrl: z.string().trim().min(1, "请填写 Webhook 地址").max(2000),
  secret: z.string().trim().max(500).optional(),
  events: z
    .array(z.enum(SUBSCRIPTION_EVENTS))
    .min(1, "请至少勾选一个接收事件")
    .default(DEFAULT_SUBSCRIPTION_EVENTS),
  enabled: z.boolean().optional(),
});

/**
 * GET /api/settings/webhooks
 * 返回当前登录用户的个人 Webhook 订阅列表（严格脱敏，仅返回 hasSecret，绝不回传明文 secret）。
 */
export async function GET() {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }

  const subscriptions = await listUserWebhookSubscriptions(userId);
  return NextResponse.json({ subscriptions });
}

/**
 * POST /api/settings/webhooks
 * 为当前登录用户新增一条个人 Webhook 订阅，含基础 SSRF 校验。
 */
export async function POST(req: Request) {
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

  const parsed = createSubscriptionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "请求参数无效" },
      { status: 400 },
    );
  }

  const urlCheck = validateWebhookUrl(parsed.data.webhookUrl);
  if (!urlCheck.ok) {
    return NextResponse.json({ error: urlCheck.error }, { status: 400 });
  }

  const subscription = await createUserWebhookSubscription(userId, {
    name: parsed.data.name,
    channel: parsed.data.channel,
    webhookUrl: urlCheck.url,
    secret: parsed.data.secret,
    events: parsed.data.events,
    enabled: parsed.data.enabled,
  });

  return NextResponse.json({ subscription }, { status: 201 });
}
