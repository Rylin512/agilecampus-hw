import { createHmac, timingSafeEqual } from "node:crypto";
import type { ProposalView } from "./types";

export type OutboundWebhookEvent = "proposal.created" | "proposal.decided";

export interface OutboundWebhookPayload {
  event: OutboundWebhookEvent;
  timestamp: string;
  proposal: ProposalView;
}

const OUTBOUND_TIMEOUT_MS = 3000;

/**
 * 使用 HMAC-SHA256 对原始请求体签名，输出格式为 `sha256=<hex>`。
 */
export function signWebhookPayload(rawBody: string, secret: string): string {
  const digest = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return `sha256=${digest}`;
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
 * 异步 fire-and-forget 出站 Webhook 发射器。
 *
 * - 未配置 `EXTERNAL_AGENT_WEBHOOK_URL` 时直接静默返回（零开销、无日志噪音）。
 * - 已配置时附带 3 秒超时与可选 HMAC-SHA256 签名发送标准事件包。
 * - 任何网络或 URL 异常内部静默吞掉，绝不阻断站内主流程。
 */
export function emitProposalWebhook(
  event: OutboundWebhookEvent,
  proposal: ProposalView,
): void {
  const url = process.env.EXTERNAL_AGENT_WEBHOOK_URL?.trim();
  if (!url) return;

  const timestamp = new Date().toISOString();
  const payload: OutboundWebhookPayload = { event, timestamp, proposal };
  const rawBody = JSON.stringify(payload);
  const secret = process.env.EXTERNAL_AGENT_WEBHOOK_SECRET?.trim() ?? "";

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-AgileCampus-Event": event,
    "X-AgileCampus-Timestamp": timestamp,
  };
  if (secret) {
    headers["X-AgileCampus-Signature"] = signWebhookPayload(rawBody, secret);
  }

  try {
    void fetch(url, {
      method: "POST",
      headers,
      body: rawBody,
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
    }).catch(() => {});
  } catch {
    // 静默吞掉同步构造异常（如非法 URL），绝不阻断主流程
  }
}
