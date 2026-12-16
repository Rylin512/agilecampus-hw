import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { projects, teamMembers, webhookSubscriptions } from "@/db/schema";
import {
  buildAdaptedWebhookRequest,
  type OutboundEventPayload,
  type WebhookChannelKind,
  type WebhookTestPayload,
} from "./channel-adapters";

export const SUBSCRIPTION_CHANNELS = ["feishu", "dingtalk", "external_bot"] as const;
export type SubscriptionChannel = (typeof SUBSCRIPTION_CHANNELS)[number];

export const SUBSCRIPTION_EVENTS = [
  "proposal.created",
  "proposal.decided",
  "tasks.deadline_digest",
] as const;
export type SubscriptionEvent = (typeof SUBSCRIPTION_EVENTS)[number];

export const DEFAULT_SUBSCRIPTION_EVENTS: SubscriptionEvent[] = [
  "proposal.created",
  "proposal.decided",
  "tasks.deadline_digest",
];

export interface WebhookSubscriptionView {
  id: string;
  userId: string;
  name: string;
  channel: SubscriptionChannel;
  webhookUrl: string;
  hasSecret: boolean;
  events: SubscriptionEvent[];
  enabled: boolean;
  lastStatus: "ok" | "error" | null;
  lastError: string | null;
  lastDeliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SubscriptionDeliveryResult {
  subscriptionId: string;
  userId: string;
  name: string;
  channel: WebhookChannelKind;
  ok: boolean;
  status?: number;
  error?: string;
}

const DELIVERY_TIMEOUT_MS = 3000;

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = nums;
  // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 0 || a === 10 || a === 127) return true;
  // 100.64.0.0/10 (CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 169.254.0.0/16 (Link-local / Cloud metadata)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16
  if (a === 192 && b === 168) return true;
  // 224.0.0.0/4 multicast & reserved
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIpv6(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "::1" || host === "::" || host === "0:0:0:0:0:0:0:1" || host === "0:0:0:0:0:0:0:0") {
    return true;
  }
  // Unique local fc00::/7 (fc.. / fd..) or Link-local fe80::/10 (fe8.. / fe9.. / fea.. / feb..)
  if (host.startsWith("fc") || host.startsWith("fd")) return true;
  if (/^fe[89ab]/i.test(host)) return true;

  // IPv4-mapped IPv6: ::ffff:127.0.0.1 or normalized hex ::ffff:7f00:1
  if (host.startsWith("::ffff:")) {
    const tail = host.slice("::ffff:".length);
    if (tail.includes(".")) {
      return isPrivateOrReservedIpv4(tail);
    }
    const hexGroups = tail.split(":");
    if (hexGroups.length === 2) {
      const hi = parseInt(hexGroups[0], 16);
      const lo = parseInt(hexGroups[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIpv4(ipv4);
      }
    }
  }
  return false;
}

/**
 * 基础 SSRF 校验：仅允许公网 http/https，拦截 localhost、127.0.0.1、::1、
 * 10.x、172.16-31.x、192.168.x、169.254.x 等内网与保留地址。
 */
export function validateWebhookUrl(
  rawUrl: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: false, error: "请填写 Webhook 地址" };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Webhook 地址格式无效" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "仅支持 http 或 https 协议的 Webhook 地址" };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    return { ok: false, error: "Webhook 地址缺少主机名" };
  }

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname === "metadata.google.internal"
  ) {
    return { ok: false, error: "出于安全策略，禁止绑定本机或内网域名作为 Webhook 地址" };
  }

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) && isPrivateOrReservedIpv4(hostname)) {
    return { ok: false, error: "出于安全策略，禁止绑定内网或回环 IP 地址" };
  }

  if (hostname.includes(":") && isPrivateOrReservedIpv6(hostname)) {
    return { ok: false, error: "出于安全策略，禁止绑定 IPv6 回环或内网地址" };
  }

  return { ok: true, url: parsed.toString() };
}

export function channelToAdapterHint(channel: SubscriptionChannel): WebhookChannelKind {
  if (channel === "feishu") return "feishu";
  if (channel === "dingtalk") return "dingtalk";
  return "generic";
}

function normalizeEvents(raw: unknown): SubscriptionEvent[] {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set<string>(SUBSCRIPTION_EVENTS);
  return [...new Set(raw.filter((item): item is SubscriptionEvent => typeof item === "string" && allowed.has(item)))];
}

/**
 * 严格脱敏序列化：绝不返回明文 secret，仅输出 hasSecret 布尔标记。
 */
export function serializeWebhookSubscription(
  row: typeof webhookSubscriptions.$inferSelect,
): WebhookSubscriptionView {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    channel: row.channel as SubscriptionChannel,
    webhookUrl: row.webhookUrl,
    hasSecret: Boolean(row.secret && row.secret.trim().length > 0),
    events: normalizeEvents(row.events),
    enabled: row.enabled,
    lastStatus: (row.lastStatus as "ok" | "error" | null) ?? null,
    lastError: row.lastError ?? null,
    lastDeliveredAt: row.lastDeliveredAt ? row.lastDeliveredAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listUserWebhookSubscriptions(
  userId: string,
): Promise<WebhookSubscriptionView[]> {
  const rows = await db
    .select()
    .from(webhookSubscriptions)
    .where(eq(webhookSubscriptions.userId, userId))
    .orderBy(desc(webhookSubscriptions.createdAt));
  return rows.map(serializeWebhookSubscription);
}

export async function createUserWebhookSubscription(
  userId: string,
  input: {
    name: string;
    channel: SubscriptionChannel;
    webhookUrl: string;
    secret?: string | null;
    events?: SubscriptionEvent[];
    enabled?: boolean;
  },
): Promise<WebhookSubscriptionView> {
  const events =
    input.events && input.events.length > 0 ? input.events : DEFAULT_SUBSCRIPTION_EVENTS;
  const cleanSecret = input.secret?.trim() || null;

  const [inserted] = await db
    .insert(webhookSubscriptions)
    .values({
      userId,
      name: input.name.trim(),
      channel: input.channel,
      webhookUrl: input.webhookUrl.trim(),
      secret: cleanSecret,
      events,
      enabled: input.enabled ?? true,
    })
    .returning();

  return serializeWebhookSubscription(inserted);
}

export async function updateUserWebhookSubscription(
  userId: string,
  id: string,
  input: {
    name?: string;
    channel?: SubscriptionChannel;
    webhookUrl?: string;
    secret?: string;
    events?: SubscriptionEvent[];
    enabled?: boolean;
  },
): Promise<WebhookSubscriptionView | null> {
  const patch: Partial<typeof webhookSubscriptions.$inferInsert> = {
    updatedAt: sql`now()` as unknown as Date,
  };
  if (input.name !== undefined) patch.name = input.name.trim();
  if (input.channel !== undefined) patch.channel = input.channel;
  if (input.webhookUrl !== undefined) patch.webhookUrl = input.webhookUrl.trim();
  if (input.events !== undefined) patch.events = input.events;
  if (input.enabled !== undefined) patch.enabled = input.enabled;
  // 密钥留空时不覆盖原密钥
  if (input.secret !== undefined && input.secret.trim().length > 0) {
    patch.secret = input.secret.trim();
  }

  const [updated] = await db
    .update(webhookSubscriptions)
    .set(patch)
    .where(and(eq(webhookSubscriptions.id, id), eq(webhookSubscriptions.userId, userId)))
    .returning();

  return updated ? serializeWebhookSubscription(updated) : null;
}

export async function deleteUserWebhookSubscription(
  userId: string,
  id: string,
): Promise<boolean> {
  const deleted = await db
    .delete(webhookSubscriptions)
    .where(and(eq(webhookSubscriptions.id, id), eq(webhookSubscriptions.userId, userId)))
    .returning({ id: webhookSubscriptions.id });
  return deleted.length > 0;
}

export async function recordSubscriptionDelivery(
  subscriptionId: string,
  result: { ok: boolean; error?: string | null },
): Promise<typeof webhookSubscriptions.$inferSelect | null> {
  const [updated] = await db
    .update(webhookSubscriptions)
    .set({
      lastStatus: result.ok ? "ok" : "error",
      lastError: result.ok ? null : (result.error ?? "投递失败").slice(0, 500),
      lastDeliveredAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(eq(webhookSubscriptions.id, subscriptionId))
    .returning();
  return updated ?? null;
}

/**
 * 向单条订阅发送一条事件包并回写最近投递状态（3 秒超时，异常内部捕获）。
 */
export async function deliverToSubscriptionRow(
  row: typeof webhookSubscriptions.$inferSelect,
  payload: OutboundEventPayload,
): Promise<SubscriptionDeliveryResult> {
  const adapted = buildAdaptedWebhookRequest({
    url: row.webhookUrl,
    secret: row.secret ?? "",
    payload,
    channelHint: channelToAdapterHint(row.channel as SubscriptionChannel),
  });

  let ok = false;
  let status: number | undefined;
  let error: string | undefined;

  try {
    const res = await fetch(adapted.url, {
      method: "POST",
      headers: adapted.headers,
      body: adapted.body,
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    status = res.status;
    ok = res.ok;
    if (!ok) {
      error = `HTTP ${res.status}`;
    }
  } catch (err: unknown) {
    ok = false;
    error = err instanceof Error ? err.message : "network_error";
  }

  await recordSubscriptionDelivery(row.id, { ok, error }).catch(() => {});

  return {
    subscriptionId: row.id,
    userId: row.userId,
    name: row.name,
    channel: adapted.channel,
    ok,
    status,
    error,
  };
}

/**
 * 一键测通：向本人指定的单条订阅立即发送「AgileCampus 通道连通测试卡片」，并回写状态。
 */
export async function testUserWebhookSubscription(
  userId: string,
  id: string,
): Promise<{
  delivery: SubscriptionDeliveryResult;
  subscription: WebhookSubscriptionView;
} | null> {
  const [row] = await db
    .select()
    .from(webhookSubscriptions)
    .where(and(eq(webhookSubscriptions.id, id), eq(webhookSubscriptions.userId, userId)));
  if (!row) return null;

  const testPayload: WebhookTestPayload = {
    event: "webhook.test",
    timestamp: new Date().toISOString(),
    subscriptionName: row.name,
    message: "如果您在群聊或外部 Bot 中收到此消息，说明 AgileCampus 个人推送通道已成功连通。",
  };

  const delivery = await deliverToSubscriptionRow(row, testPayload);
  const [fresh] = await db
    .select()
    .from(webhookSubscriptions)
    .where(eq(webhookSubscriptions.id, row.id));

  return {
    delivery,
    subscription: serializeWebhookSubscription(fresh ?? row),
  };
}

/**
 * 查询某用户在某事件下所有已启用的订阅记录（严格按 userId 隔离）。
 */
export async function listEnabledSubscriptionsForUsers(
  userIds: string[],
  event: SubscriptionEvent,
): Promise<(typeof webhookSubscriptions.$inferSelect)[]> {
  if (userIds.length === 0) return [];
  const rows = await db
    .select()
    .from(webhookSubscriptions)
    .where(
      and(
        inArray(webhookSubscriptions.userId, [...new Set(userIds)]),
        eq(webhookSubscriptions.enabled, true),
      ),
    );
  return rows.filter((row) => normalizeEvents(row.events).includes(event));
}

/**
 * 查询某项目全部团队成员 userId（用于提案推送时严格限定在项目成员内）。
 */
export async function listProjectMemberUserIds(
  projectId: string,
  fallbackActorId?: string,
): Promise<string[]> {
  const rows = await db
    .select({ userId: teamMembers.userId })
    .from(projects)
    .innerJoin(teamMembers, eq(projects.teamId, teamMembers.teamId))
    .where(eq(projects.id, projectId));

  const ids = new Set(rows.map((r) => r.userId));
  if (ids.size === 0 && fallbackActorId) {
    ids.add(fallbackActorId);
  }
  return [...ids];
}

/**
 * 查询全平台所有开启了指定事件的订阅记录（供服务器 Cron 按用户分组独立推送）。
 */
export async function listAllEnabledSubscriptionsByEvent(
  event: SubscriptionEvent,
): Promise<(typeof webhookSubscriptions.$inferSelect)[]> {
  const rows = await db
    .select()
    .from(webhookSubscriptions)
    .where(eq(webhookSubscriptions.enabled, true));
  return rows.filter((row) => normalizeEvents(row.events).includes(event));
}
