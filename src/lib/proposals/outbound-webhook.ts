import { createHmac, timingSafeEqual } from "node:crypto";
import {
  buildAdaptedWebhookRequest,
  signGenericWebhook,
  type DeadlineDigestPayload,
  type DeadlineDigestTask,
  type OutboundEventPayload,
  type OutboundWebhookEvent,
  type OutboundWebhookPayload,
  type WebhookChannelKind,
} from "./channel-adapters";
import {
  deliverToSubscriptionRow,
  listEnabledSubscriptionsForUsers,
  listProjectMemberUserIds,
  type SubscriptionDeliveryResult,
  type SubscriptionEvent,
} from "./webhook-subscriptions";
import type { ProposalView } from "./types";

export type {
  DeadlineDigestPayload,
  DeadlineDigestTask,
  OutboundEventPayload,
  OutboundWebhookEvent,
  OutboundWebhookPayload,
  SubscriptionDeliveryResult,
  WebhookChannelKind,
};

export interface OutboundWebhookTarget {
  envKey: "EXTERNAL_AGENT_WEBHOOK_URL" | "FEISHU_WEBHOOK_URL" | "DINGTALK_WEBHOOK_URL";
  url: string;
  secret: string;
}

export interface OutboundDeliveryResult {
  envKey: OutboundWebhookTarget["envKey"];
  channel: WebhookChannelKind;
  ok: boolean;
  status?: number;
  error?: string;
}

const OUTBOUND_TIMEOUT_MS = 3000;

/**
 * 使用 HMAC-SHA256 对原始请求体签名，输出格式为 `sha256=<hex>`。
 */
export function signWebhookPayload(rawBody: string, secret: string): string {
  return signGenericWebhook(rawBody, secret);
}

/**
 * 常量时间校验 `X-AgileCampus-Signature`（支持 `sha256=<hex>` 或纯 `<hex>`）。
 */
export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) return false;
  const trimmed = signatureHeader.trim();
  const providedHex = trimmed.replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) return false;

  const expectedHex = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const providedBuf = Buffer.from(providedHex, "utf8");
  if (expectedBuf.length !== providedBuf.length) return false;
  return timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * 读取当前环境已配置的所有出站渠道目标（兼容通用外部 Bot + 飞书 + 钉钉）。
 */
export function listConfiguredOutboundTargets(): OutboundWebhookTarget[] {
  const candidates: Array<{
    envKey: OutboundWebhookTarget["envKey"];
    url: string | undefined;
    secret: string | undefined;
  }> = [
    {
      envKey: "EXTERNAL_AGENT_WEBHOOK_URL",
      url: process.env.EXTERNAL_AGENT_WEBHOOK_URL,
      secret: process.env.EXTERNAL_AGENT_WEBHOOK_SECRET,
    },
    {
      envKey: "FEISHU_WEBHOOK_URL",
      url: process.env.FEISHU_WEBHOOK_URL,
      secret: process.env.FEISHU_WEBHOOK_SECRET,
    },
    {
      envKey: "DINGTALK_WEBHOOK_URL",
      url: process.env.DINGTALK_WEBHOOK_URL,
      secret: process.env.DINGTALK_WEBHOOK_SECRET,
    },
  ];

  const targets: OutboundWebhookTarget[] = [];
  for (const item of candidates) {
    const url = item.url?.trim();
    if (!url) continue;
    targets.push({
      envKey: item.envKey,
      url,
      secret: item.secret?.trim() ?? "",
    });
  }
  return targets;
}

/**
 * 并行向所有已配置渠道派发出站事件，返回逐渠道投递结果（单渠道 3 秒超时，内部静默捕获错误）。
 */
export function dispatchOutboundEvent(
  payload: OutboundEventPayload,
): Promise<OutboundDeliveryResult[]> {
  const targets = listConfiguredOutboundTargets();
  if (targets.length === 0) return Promise.resolve([]);

  const tasks = targets.map((target): Promise<OutboundDeliveryResult> => {
    const adapted = buildAdaptedWebhookRequest({
      url: target.url,
      secret: target.secret,
      payload,
    });
    try {
      return fetch(adapted.url, {
        method: "POST",
        headers: adapted.headers,
        body: adapted.body,
        signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
      })
        .then((res) => ({
          envKey: target.envKey,
          channel: adapted.channel,
          ok: res.ok,
          status: res.status,
        }))
        .catch((err: unknown) => ({
          envKey: target.envKey,
          channel: adapted.channel,
          ok: false,
          error: err instanceof Error ? err.message : "network_error",
        }));
    } catch (err: unknown) {
      return Promise.resolve({
        envKey: target.envKey,
        channel: adapted.channel,
        ok: false,
        error: err instanceof Error ? err.message : "invalid_request",
      });
    }
  });

  return Promise.all(tasks);
}

/**
 * 按提案所属项目成员（或触发人 actorId）精准分发至数据库中的用户订阅记录，
 * 并异步回写各订阅的 lastStatus / lastError / lastDeliveredAt。
 * 严格隔离：仅推送给项目成员名下开启且订阅了该事件的渠道。
 */
export async function dispatchProposalToUserSubscriptions(
  event: "proposal.created" | "proposal.decided",
  proposal: ProposalView,
  prebuiltPayload?: OutboundWebhookPayload,
): Promise<SubscriptionDeliveryResult[]> {
  try {
    const memberIds = await listProjectMemberUserIds(proposal.projectId, proposal.actorId);
    if (memberIds.length === 0) return [];
    const subscriptions = await listEnabledSubscriptionsForUsers(memberIds, event);
    if (subscriptions.length === 0) return [];

    const payload: OutboundWebhookPayload = prebuiltPayload ?? {
      event,
      timestamp: new Date().toISOString(),
      proposal,
    };

    return Promise.all(
      subscriptions.map((sub) => deliverToSubscriptionRow(sub, payload)),
    );
  } catch {
    return [];
  }
}

/**
 * 仅向指定单个用户自己的已启用订阅推送事件（严格用户隔离）。
 */
export async function dispatchEventToUserSubscriptions(
  userId: string,
  event: SubscriptionEvent,
  payload: OutboundEventPayload,
): Promise<SubscriptionDeliveryResult[]> {
  const subscriptions = await listEnabledSubscriptionsForUsers([userId], event);
  if (subscriptions.length === 0) return [];
  return Promise.all(
    subscriptions.map((sub) => deliverToSubscriptionRow(sub, payload)),
  );
}

/**
 * 异步 fire-and-forget 出站 Webhook 发射器。
 *
 * - 优先按项目成员 / 触发人查询数据库中的用户订阅（webhook_subscriptions）并精准隔离推送；
 * - 同时保留对环境变量（EXTERNAL_AGENT_WEBHOOK_URL / FEISHU_WEBHOOK_URL / DINGTALK_WEBHOOK_URL）的兜底兼容；
 * - 严格限制 3 秒超时，任何网络或异常内部静默吞掉，绝不阻断站内主流程。
 */
export function emitProposalWebhook(
  event: "proposal.created" | "proposal.decided",
  proposal: ProposalView,
): void {
  const payload: OutboundWebhookPayload = {
    event,
    timestamp: new Date().toISOString(),
    proposal,
  };

  // 1. 环境变量兜底（保持同步发起以 100% 向后兼容方案 A 与既有单测）
  const envTargets = listConfiguredOutboundTargets();
  if (envTargets.length > 0) {
    void dispatchOutboundEvent(payload).catch(() => {});
  }

  // 2. 数据库用户订阅（按项目成员严格隔离并异步回写投递状态）
  void dispatchProposalToUserSubscriptions(event, proposal, payload).catch(() => {});
}
