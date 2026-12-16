import { createHmac, timingSafeEqual } from "node:crypto";
import type { ProposalView } from "./types";

export type WebhookChannelKind = "feishu" | "dingtalk" | "generic";

export type OutboundWebhookEvent =
  | "proposal.created"
  | "proposal.decided"
  | "tasks.deadline_digest"
  | "webhook.test";

export interface OutboundWebhookPayload {
  event: "proposal.created" | "proposal.decided";
  timestamp: string;
  proposal: ProposalView;
}

export interface DeadlineDigestTask {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string | null;
  projectId: string;
  projectName: string;
  assigneeName?: string | null;
}

export interface DeadlineDigestPayload {
  event: "tasks.deadline_digest";
  timestamp: string;
  generatedAt: string;
  today: string;
  projectId: string | null;
  summary: {
    overdueCount: number;
    dueTodayCount: number;
    dueWithin24hCount: number;
    totalCount: number;
  };
  overdue: DeadlineDigestTask[];
  dueToday: DeadlineDigestTask[];
  dueWithin24h: DeadlineDigestTask[];
}

export interface WebhookTestPayload {
  event: "webhook.test";
  timestamp: string;
  subscriptionName: string;
  message: string;
}

export type OutboundEventPayload =
  | OutboundWebhookPayload
  | DeadlineDigestPayload
  | WebhookTestPayload;

export interface AdaptedWebhookRequest {
  channel: WebhookChannelKind;
  url: string;
  headers: Record<string, string>;
  body: string;
}

function getSiteOrigin(): string {
  return (process.env.AGILECAMPUS_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
}

/**
 * 按 Webhook URL 域名自动识别目标渠道（兼容直接填入 EXTERNAL_AGENT_WEBHOOK_URL 的飞书/钉钉地址）。
 */
export function detectWebhookChannel(url: string): WebhookChannelKind {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    if (
      hostname === "open.feishu.cn" ||
      hostname.endsWith(".open.feishu.cn") ||
      hostname === "open.larksuite.com" ||
      hostname.endsWith(".open.larksuite.com")
    ) {
      return "feishu";
    }
    if (hostname === "oapi.dingtalk.com" || hostname.endsWith(".oapi.dingtalk.com")) {
      return "dingtalk";
    }
    return "generic";
  } catch {
    return "generic";
  }
}

/**
 * 通用渠道 HMAC-SHA256 签名，输出格式为 `sha256=<hex>`。
 */
export function signGenericWebhook(rawBody: string, secret: string): string {
  const digest = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return `sha256=${digest}`;
}

/**
 * 飞书自定义机器人 v2 签名：HMAC-SHA256(key = `${timestamp}\n${secret}`, data = "") → Base64。
 */
export function signFeishuWebhook(timestampSeconds: string, secret: string): string {
  const key = `${timestampSeconds}\n${secret}`;
  return createHmac("sha256", key).update("").digest("base64");
}

/**
 * 钉钉自定义机器人 / 回调签名：HMAC-SHA256(key = secret, data = `${timestamp}\n${secret}`) → Base64。
 */
export function signDingtalkRawBase64(timestampMs: string, secret: string): string {
  const stringToSign = `${timestampMs}\n${secret}`;
  return createHmac("sha256", secret).update(stringToSign, "utf8").digest("base64");
}

/**
 * 钉钉自定义机器人 URL 查询参数签名（Base64 后执行 encodeURIComponent）。
 */
export function signDingtalkWebhook(timestampMs: string, secret: string): string {
  return encodeURIComponent(signDingtalkRawBase64(timestampMs, secret));
}

/**
 * 常量时间校验钉钉回调签名（兼容原始 Base64 与 URL-encoded Base64）。
 */
export function verifyDingtalkSignature(
  timestamp: string | null | undefined,
  signature: string | null | undefined,
  secret: string,
): boolean {
  if (!timestamp || !signature || !secret) return false;
  const expectedBase64 = signDingtalkRawBase64(timestamp.trim(), secret);
  let normalizedProvided = signature.trim();
  try {
    if (normalizedProvided.includes("%")) {
      normalizedProvided = decodeURIComponent(normalizedProvided);
    }
  } catch {
    return false;
  }
  const expectedBuf = Buffer.from(expectedBase64, "utf8");
  const providedBuf = Buffer.from(normalizedProvided, "utf8");
  if (expectedBuf.length !== providedBuf.length) return false;
  return timingSafeEqual(expectedBuf, providedBuf);
}

const STATUS_LABELS: Record<ProposalView["status"], string> = {
  pending: "待人工拍板",
  committed: "已采纳落库",
  rejected: "已驳回",
  rolled_back: "已回滚",
  expired: "已过期",
};

function formatProposalSummaryLines(proposal: ProposalView): string[] {
  const lines = [
    `**提案标题**：${proposal.title}`,
    `**所属项目**：${proposal.projectName ?? proposal.projectId}`,
    `**来源代理**：${proposal.agentLabel}`,
    `**当前状态**：${STATUS_LABELS[proposal.status] ?? proposal.status}`,
    `**护栏体检**：${proposal.guardrailReport.scoreText}`,
    `**变更条数**：${proposal.operations.length} 项原子操作`,
  ];
  if (proposal.reasoning.trim()) {
    lines.push(`**推理摘要**：${proposal.reasoning.trim().slice(0, 260)}`);
  }
  return lines;
}

function formatDigestTaskList(
  siteOrigin: string,
  items: DeadlineDigestTask[],
  limit = 6,
): string {
  if (items.length === 0) return "暂无";
  const shown = items.slice(0, limit).map((task) => {
    const url = `${siteOrigin}/projects/${task.projectId}/tasks/${task.id}`;
    const due = task.dueDate ? `（截止 ${task.dueDate}）` : "";
    return `- [${task.title}](${url}) · ${task.projectName}${due}`;
  });
  if (items.length > limit) {
    shown.push(`- 其余 ${items.length - limit} 项请前往看板查看`);
  }
  return shown.join("\n");
}

function buildFeishuCardBody(
  payload: OutboundEventPayload,
  secret: string,
  nowMs: number,
): Record<string, unknown> {
  const siteOrigin = getSiteOrigin();
  let card: Record<string, unknown>;

  if (payload.event === "webhook.test") {
    card = {
      config: { wide_screen_mode: true },
      header: {
        template: "green",
        title: {
          tag: "plain_text",
          content: "AgileCampus 通道连通测试卡片",
        },
      },
      elements: [
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content: [
              `**订阅名称**：${payload.subscriptionName}`,
              `**测试时间**：${payload.timestamp}`,
              `**说明**：${payload.message}`,
            ].join("\n"),
          },
        },
        {
          tag: "action",
          actions: [
            {
              tag: "button",
              text: { tag: "plain_text", content: "返回 AgileCampus 设置" },
              type: "primary",
              url: `${siteOrigin}/settings`,
            },
          ],
        },
      ],
    };
  } else if (payload.event === "tasks.deadline_digest") {
    const jumpUrl = payload.projectId
      ? `${siteOrigin}/projects/${payload.projectId}`
      : `${siteOrigin}/dashboard`;
    const { summary } = payload;
    const headerTemplate = summary.overdueCount > 0 ? "red" : summary.dueTodayCount > 0 ? "orange" : "blue";
    card = {
      config: { wide_screen_mode: true },
      header: {
        template: headerTemplate,
        title: {
          tag: "plain_text",
          content: `AgileCampus 临期任务汇总（${payload.today} · 共 ${summary.totalCount} 项）`,
        },
      },
      elements: [
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content: [
              `**已逾期（${summary.overdueCount}）**\n${formatDigestTaskList(siteOrigin, payload.overdue)}`,
              `**今日截止（${summary.dueTodayCount}）**\n${formatDigestTaskList(siteOrigin, payload.dueToday)}`,
              `**未来 24 小时截止（${summary.dueWithin24hCount}）**\n${formatDigestTaskList(siteOrigin, payload.dueWithin24h)}`,
            ].join("\n\n"),
          },
        },
        {
          tag: "action",
          actions: [
            {
              tag: "button",
              text: { tag: "plain_text", content: "前往工作台查看" },
              type: "primary",
              url: jumpUrl,
            },
          ],
        },
      ],
    };
  } else {
    const { proposal } = payload;
    const isCreated = payload.event === "proposal.created";
    const projectUrl = `${siteOrigin}/projects/${proposal.projectId}`;
    const headerTemplate =
      proposal.status === "committed"
        ? "green"
        : proposal.status === "rejected"
          ? "grey"
          : isCreated
            ? "blue"
            : "indigo";

    const actions: Array<Record<string, unknown>> = [
      {
        tag: "button",
        text: { tag: "plain_text", content: "查看项目看板" },
        type: "default",
        url: projectUrl,
      },
    ];

    if (proposal.status === "pending") {
      actions.unshift(
        {
          tag: "button",
          text: { tag: "plain_text", content: "采纳并落库" },
          type: "primary",
          value: { proposalId: proposal.id, decision: "commit" },
        },
        {
          tag: "button",
          text: { tag: "plain_text", content: "驳回提案" },
          type: "danger",
          value: { proposalId: proposal.id, decision: "reject" },
        },
      );
    }

    card = {
      config: { wide_screen_mode: true },
      header: {
        template: headerTemplate,
        title: {
          tag: "plain_text",
          content: isCreated
            ? `新提案待拍板：${proposal.title}`
            : `提案状态更新：${proposal.title}`,
        },
      },
      elements: [
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content: formatProposalSummaryLines(proposal).join("\n"),
          },
        },
        {
          tag: "action",
          actions,
        },
      ],
    };
  }

  const body: Record<string, unknown> = {
    msg_type: "interactive",
    card,
  };

  if (secret) {
    const timestampSeconds = String(Math.floor(nowMs / 1000));
    body.timestamp = timestampSeconds;
    body.sign = signFeishuWebhook(timestampSeconds, secret);
  }

  return body;
}

function buildDingtalkActionCard(
  payload: OutboundEventPayload,
): Record<string, unknown> {
  const siteOrigin = getSiteOrigin();

  if (payload.event === "webhook.test") {
    const title = "AgileCampus 通道连通测试卡片";
    const text = [
      `### ${title}`,
      `- **订阅名称**：${payload.subscriptionName}`,
      `- **测试时间**：${payload.timestamp}`,
      `- **说明**：${payload.message}`,
    ].join("\n");
    return {
      msgtype: "actionCard",
      actionCard: {
        title,
        text,
        btnOrientation: "0",
        btns: [{ title: "返回 AgileCampus 设置", actionURL: `${siteOrigin}/settings` }],
      },
    };
  }

  if (payload.event === "tasks.deadline_digest") {
    const jumpUrl = payload.projectId
      ? `${siteOrigin}/projects/${payload.projectId}`
      : `${siteOrigin}/dashboard`;
    const { summary } = payload;
    const title = `AgileCampus 临期任务汇总（共 ${summary.totalCount} 项）`;
    const text = [
      `### ${title}`,
      `统计日期：${payload.today}`,
      "",
      `#### 已逾期（${summary.overdueCount}）`,
      formatDigestTaskList(siteOrigin, payload.overdue),
      "",
      `#### 今日截止（${summary.dueTodayCount}）`,
      formatDigestTaskList(siteOrigin, payload.dueToday),
      "",
      `#### 未来 24 小时截止（${summary.dueWithin24hCount}）`,
      formatDigestTaskList(siteOrigin, payload.dueWithin24h),
    ].join("\n");

    return {
      msgtype: "actionCard",
      actionCard: {
        title,
        text,
        btnOrientation: "0",
        btns: [{ title: "前往工作台查看", actionURL: jumpUrl }],
      },
    };
  }

  const { proposal } = payload;
  const isCreated = payload.event === "proposal.created";
  const projectUrl = `${siteOrigin}/projects/${proposal.projectId}`;
  const title = isCreated
    ? `新提案待拍板：${proposal.title}`
    : `提案状态更新：${proposal.title}`;
  const text = [
    `### ${title}`,
    ...formatProposalSummaryLines(proposal).map((line) => `- ${line}`),
    `- **提案 ID**：\`${proposal.id}\``,
  ].join("\n");

  const btns =
    proposal.status === "pending"
      ? [
          {
            title: "采纳并落库",
            actionURL: `${projectUrl}?proposalId=${proposal.id}&decision=commit`,
          },
          {
            title: "驳回提案",
            actionURL: `${projectUrl}?proposalId=${proposal.id}&decision=reject`,
          },
          {
            title: "查看项目看板",
            actionURL: projectUrl,
          },
        ]
      : [{ title: "查看项目看板", actionURL: projectUrl }];

  return {
    msgtype: "actionCard",
    actionCard: {
      title,
      text,
      btnOrientation: "1",
      btns,
    },
  };
}

function appendDingtalkAuthParams(url: string, timestampMs: string, sign: string): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}timestamp=${timestampMs}&sign=${sign}`;
}

/**
 * 将标准出站事件按目标 URL 自动转换为飞书卡片 / 钉钉 ActionCard / 通用 Webhook 请求。
 */
export function buildAdaptedWebhookRequest(options: {
  url: string;
  secret?: string;
  payload: OutboundEventPayload;
  nowMs?: number;
  channelHint?: WebhookChannelKind;
}): AdaptedWebhookRequest {
  const detected = detectWebhookChannel(options.url);
  const channel = detected !== "generic" ? detected : (options.channelHint ?? "generic");
  const secret = options.secret?.trim() ?? "";
  const nowMs = options.nowMs ?? Date.now();

  if (channel === "feishu") {
    const bodyObj = buildFeishuCardBody(options.payload, secret, nowMs);
    return {
      channel,
      url: options.url,
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(bodyObj),
    };
  }

  if (channel === "dingtalk") {
    const bodyObj = buildDingtalkActionCard(options.payload);
    let targetUrl = options.url;
    if (secret) {
      const timestampMs = String(nowMs);
      const sign = signDingtalkWebhook(timestampMs, secret);
      targetUrl = appendDingtalkAuthParams(options.url, timestampMs, sign);
    }
    return {
      channel,
      url: targetUrl,
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(bodyObj),
    };
  }

  const rawBody = JSON.stringify(options.payload);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-AgileCampus-Event": options.payload.event,
    "X-AgileCampus-Timestamp": options.payload.timestamp,
  };
  if (secret) {
    headers["X-AgileCampus-Signature"] = signGenericWebhook(rawBody, secret);
  }

  return {
    channel: "generic",
    url: options.url,
    headers,
    body: rawBody,
  };
}
