import { createHmac, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { projects, teamMembers, teams, users } from "@/db/schema";
import { GET } from "@/app/api/webhooks/external-agents/route";
import { POST as feishuCardActionPOST } from "@/app/api/webhooks/feishu/card-action/route";
import { POST as dingtalkCardActionPOST } from "@/app/api/webhooks/dingtalk/card-action/route";
import {
  buildAdaptedWebhookRequest,
  detectWebhookChannel,
  signDingtalkWebhook,
  signFeishuWebhook,
  verifyDingtalkSignature,
} from "@/lib/proposals/channel-adapters";
import {
  dispatchProposalToUserSubscriptions,
  emitProposalWebhook,
  signWebhookPayload,
  verifyWebhookSignature,
} from "@/lib/proposals/outbound-webhook";
import {
  createUserWebhookSubscription,
  deleteUserWebhookSubscription,
  listUserWebhookSubscriptions,
  testUserWebhookSubscription,
  updateUserWebhookSubscription,
  validateWebhookUrl,
} from "@/lib/proposals/webhook-subscriptions";
import type { ProposalView } from "@/lib/proposals/types";

const ENV_KEYS = [
  "EXTERNAL_AGENT_WEBHOOK_URL",
  "EXTERNAL_AGENT_WEBHOOK_SECRET",
  "FEISHU_WEBHOOK_URL",
  "FEISHU_WEBHOOK_SECRET",
  "FEISHU_VERIFICATION_TOKEN",
  "DINGTALK_WEBHOOK_URL",
  "DINGTALK_WEBHOOK_SECRET",
  "DINGTALK_CALLBACK_SECRET",
] as const;

const ORIGINAL_ENV: Record<(typeof ENV_KEYS)[number], string | undefined> = Object.fromEntries(
  ENV_KEYS.map((key) => [key, process.env[key]]),
) as Record<(typeof ENV_KEYS)[number], string | undefined>;

function restoreEnv() {
  for (const key of ENV_KEYS) {
    if (ORIGINAL_ENV[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = ORIGINAL_ENV[key];
    }
  }
}

function clearAllWebhookEnv() {
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
}

const sampleProposal: ProposalView = {
  id: "00000000-0000-4000-8000-000000000001",
  projectId: "00000000-0000-4000-8000-000000000002",
  groupId: null,
  sourceMessageId: null,
  source: "mcp_external",
  agentLabel: "Grok Bot via Webhook",
  triggerEvent: "external_webhook.propose",
  triggerTaskId: null,
  actorId: "00000000-0000-4000-8000-000000000003",
  status: "pending",
  title: "补充核心接口压测任务",
  reasoning: "夜间巡检发现压测覆盖不足",
  panguAuditStatus: "pending",
  panguAuditNote: null,
  operations: [
    {
      kind: "create_task",
      title: "编写压测脚本",
      priority: "high",
    },
  ],
  beforeSnapshot: null,
  guardrailReport: {
    passed: true,
    scoreText: "6/6 硬约束通过",
    checks: [],
  },
  decidedById: null,
  decidedChannel: null,
  decidedAt: null,
  createdAt: "2026-12-14T09:00:00.000Z",
};

describe("External autonomous agent bidirectional webhook", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    restoreEnv();
  });

  it("GET returns self-describing protocol JSON with supported providers and examples", async () => {
    const res = await GET();
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      protocol: string;
      endpoint: string;
      providers: Array<{ id: string; agentLabel: string }>;
      authentication: {
        bearer: { header: string; required: boolean };
        hmac: { header: string; algorithm: string };
      };
      inbound: {
        actions: string[];
        examples: { propose: Record<string, unknown>; decide: Record<string, unknown> };
      };
      outbound: { events: string[]; headers: string[] };
    };

    expect(body.protocol).toBe("agilecampus.external-agent-webhook.v1");
    expect(body.endpoint).toBe("/api/webhooks/external-agents");
    expect(body.providers).toEqual([
      { id: "grok_bot", agentLabel: "Grok Bot via Webhook" },
      { id: "openai_dots", agentLabel: "OpenAI Dots via Webhook" },
      { id: "meta_muse", agentLabel: "Meta Muse via Webhook" },
      { id: "generic", agentLabel: "External Bot via Webhook" },
    ]);
    expect(body.authentication.bearer.header).toBe("Authorization");
    expect(body.authentication.bearer.required).toBe(true);
    expect(body.authentication.hmac.header).toBe("X-AgileCampus-Signature");
    expect(body.authentication.hmac.algorithm).toBe("HMAC-SHA256");
    expect(body.inbound.actions).toEqual(["propose", "decide"]);
    expect(body.inbound.examples.propose.action).toBe("propose");
    expect(body.inbound.examples.decide.action).toBe("decide");
    expect(body.outbound.events).toEqual(["proposal.created", "proposal.decided"]);
    expect(body.outbound.headers).toContain("X-AgileCampus-Signature");
  });

  it("generates and verifies HMAC-SHA256 signatures safely", () => {
    const rawBody = JSON.stringify({ action: "propose", provider: "openai_dots" });
    const secret = "test-webhook-secret-key";
    const signature = signWebhookPayload(rawBody, secret);

    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verifyWebhookSignature(rawBody, signature, secret)).toBe(true);
    expect(verifyWebhookSignature(rawBody, signature.replace(/^sha256=/, ""), secret)).toBe(true);

    // Tampered body, wrong secret, or invalid signature must fail
    expect(verifyWebhookSignature(`${rawBody} `, secret ? signature : "", secret)).toBe(false);
    expect(verifyWebhookSignature(rawBody, signature, "wrong-secret")).toBe(false);
    expect(verifyWebhookSignature(rawBody, "sha256=deadbeef", secret)).toBe(false);
    expect(verifyWebhookSignature(rawBody, null, secret)).toBe(false);
    expect(verifyWebhookSignature(rawBody, "", secret)).toBe(false);
  });

  it("silently skips outbound webhook when EXTERNAL_AGENT_WEBHOOK_URL is unset", () => {
    clearAllWebhookEnv();

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(() => emitProposalWebhook("proposal.created", sampleProposal)).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("dispatches signed outbound webhook and silently swallows network failures", async () => {
    clearAllWebhookEnv();
    process.env.EXTERNAL_AGENT_WEBHOOK_URL = "https://bot.example.com/webhook";
    process.env.EXTERNAL_AGENT_WEBHOOK_SECRET = "outbound-secret";

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("ECONNREFUSED"));

    expect(() => emitProposalWebhook("proposal.decided", sampleProposal)).not.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://bot.example.com/webhook");
    expect(init?.method).toBe("POST");
    expect(init?.signal).toBeDefined();

    const headers = init?.headers as Record<string, string>;
    const bodyText = String(init?.body ?? "");
    expect(headers["X-AgileCampus-Event"]).toBe("proposal.decided");
    expect(headers["X-AgileCampus-Timestamp"]).toBeTruthy();
    expect(
      verifyWebhookSignature(bodyText, headers["X-AgileCampus-Signature"], "outbound-secret"),
    ).toBe(true);

    // Allow microtask rejection handler to settle without unhandled rejection
    await Promise.resolve();
  });

  it("auto-detects Feishu, Lark, DingTalk, and generic webhook domains", () => {
    expect(
      detectWebhookChannel("https://open.feishu.cn/open-apis/bot/v2/hook/abc-123"),
    ).toBe("feishu");
    expect(
      detectWebhookChannel("https://open.larksuite.com/open-apis/bot/v2/hook/xyz-456"),
    ).toBe("feishu");
    expect(
      detectWebhookChannel("https://oapi.dingtalk.com/robot/send?access_token=demo"),
    ).toBe("dingtalk");
    expect(detectWebhookChannel("https://bot.example.com/webhook")).toBe("generic");
    expect(detectWebhookChannel("not-a-valid-url")).toBe("generic");
  });

  it("builds and signs Feishu interactive card according to v2 bot spec", () => {
    const timestamp = "1734355200";
    const secret = "feishu-secret-key";
    const expectedSign = createHmac("sha256", `${timestamp}\n${secret}`)
      .update("")
      .digest("base64");

    expect(signFeishuWebhook(timestamp, secret)).toBe(expectedSign);

    const adapted = buildAdaptedWebhookRequest({
      url: "https://open.feishu.cn/open-apis/bot/v2/hook/demo-token",
      secret,
      nowMs: Number(timestamp) * 1000,
      payload: {
        event: "proposal.created",
        timestamp: "2026-12-16T00:00:00.000Z",
        proposal: sampleProposal,
      },
    });

    expect(adapted.channel).toBe("feishu");
    expect(adapted.url).toBe("https://open.feishu.cn/open-apis/bot/v2/hook/demo-token");
    const parsed = JSON.parse(adapted.body) as {
      msg_type: string;
      timestamp: string;
      sign: string;
      card: {
        elements: Array<{ tag: string; actions?: Array<{ value?: Record<string, string> }> }>;
      };
    };
    expect(parsed.msg_type).toBe("interactive");
    expect(parsed.timestamp).toBe(timestamp);
    expect(parsed.sign).toBe(expectedSign);

    const actionBlock = parsed.card.elements.find((el) => el.tag === "action");
    expect(actionBlock?.actions?.some((a) => a.value?.proposalId === sampleProposal.id && a.value?.decision === "commit")).toBe(true);
    expect(actionBlock?.actions?.some((a) => a.value?.proposalId === sampleProposal.id && a.value?.decision === "reject")).toBe(true);
  });

  it("builds and signs DingTalk actionCard and appends timestamp & sign query params", () => {
    const timestampMs = "1734355200123";
    const secret = "SECdingtalktestsecret";
    const expectedRawBase64 = createHmac("sha256", secret)
      .update(`${timestampMs}\n${secret}`, "utf8")
      .digest("base64");
    const expectedEncoded = encodeURIComponent(expectedRawBase64);

    expect(signDingtalkWebhook(timestampMs, secret)).toBe(expectedEncoded);
    expect(verifyDingtalkSignature(timestampMs, expectedRawBase64, secret)).toBe(true);
    expect(verifyDingtalkSignature(timestampMs, expectedEncoded, secret)).toBe(true);
    expect(verifyDingtalkSignature(timestampMs, "invalid-sign", secret)).toBe(false);

    const adapted = buildAdaptedWebhookRequest({
      url: "https://oapi.dingtalk.com/robot/send?access_token=demo",
      secret,
      nowMs: Number(timestampMs),
      payload: {
        event: "proposal.created",
        timestamp: "2026-12-16T00:00:00.000Z",
        proposal: sampleProposal,
      },
    });

    expect(adapted.channel).toBe("dingtalk");
    expect(adapted.url).toBe(
      `https://oapi.dingtalk.com/robot/send?access_token=demo&timestamp=${timestampMs}&sign=${expectedEncoded}`,
    );
    const parsed = JSON.parse(adapted.body) as {
      msgtype: string;
      actionCard: { title: string; text: string; btns: Array<{ title: string; actionURL: string }> };
    };
    expect(parsed.msgtype).toBe("actionCard");
    expect(parsed.actionCard.text).toContain(sampleProposal.title);
    expect(parsed.actionCard.btns.length).toBeGreaterThanOrEqual(2);
  });

  it("dispatches in parallel to Feishu, DingTalk, and generic channels when configured", async () => {
    clearAllWebhookEnv();
    process.env.EXTERNAL_AGENT_WEBHOOK_URL = "https://bot.example.com/webhook";
    process.env.FEISHU_WEBHOOK_URL = "https://open.feishu.cn/open-apis/bot/v2/hook/demo";
    process.env.FEISHU_WEBHOOK_SECRET = "feishu-sec";
    process.env.DINGTALK_WEBHOOK_URL = "https://oapi.dingtalk.com/robot/send?access_token=demo";
    process.env.DINGTALK_WEBHOOK_SECRET = "dingtalk-sec";

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    emitProposalWebhook("proposal.created", sampleProposal);
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    const calledUrls = fetchSpy.mock.calls.map(([u]) => String(u));
    expect(calledUrls[0]).toBe("https://bot.example.com/webhook");
    expect(calledUrls[1]).toBe("https://open.feishu.cn/open-apis/bot/v2/hook/demo");
    expect(calledUrls[2]).toContain("https://oapi.dingtalk.com/robot/send?access_token=demo&timestamp=");
    expect(calledUrls[2]).toContain("&sign=");

    await Promise.resolve();
  });

  it("handles Feishu url_verification handshake and rejects mismatched verification token", async () => {
    clearAllWebhookEnv();
    process.env.FEISHU_VERIFICATION_TOKEN = "verify-tok-123";

    const okReq = new Request("http://localhost:3000/api/webhooks/feishu/card-action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "url_verification",
        token: "verify-tok-123",
        challenge: "challenge-xyz-789",
      }),
    });
    const okRes = await feishuCardActionPOST(okReq);
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ challenge: "challenge-xyz-789" });

    const badTokenReq = new Request("http://localhost:3000/api/webhooks/feishu/card-action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: "wrong-token",
        action: {
          value: { proposalId: sampleProposal.id, decision: "commit" },
        },
      }),
    });
    const badRes = await feishuCardActionPOST(badTokenReq);
    expect(badRes.status).toBe(401);
  });

  it("blocks DingTalk callback requests when signature is missing or invalid", async () => {
    clearAllWebhookEnv();
    process.env.DINGTALK_CALLBACK_SECRET = "ding-callback-secret";

    const missingSignReq = new Request("http://localhost:3000/api/webhooks/dingtalk/card-action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proposalId: sampleProposal.id, decision: "commit" }),
    });
    const missingRes = await dingtalkCardActionPOST(missingSignReq);
    expect(missingRes.status).toBe(401);

    const badSignReq = new Request("http://localhost:3000/api/webhooks/dingtalk/card-action", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        timestamp: "1734355200123",
        sign: "tampered-signature",
      },
      body: JSON.stringify({ proposalId: sampleProposal.id, decision: "reject" }),
    });
    const badRes = await dingtalkCardActionPOST(badSignReq);
    expect(badRes.status).toBe(401);
  });

  it("blocks internal / loopback / metadata SSRF URLs and allows public webhooks", () => {
    const blockedUrls = [
      "http://localhost:3000/hook",
      "http://127.0.0.1:8080/hook",
      "http://[::1]:3000/hook",
      "http://10.0.0.8/internal",
      "http://172.16.5.4/internal",
      "http://172.31.255.1/internal",
      "http://192.168.1.100/internal",
      "http://169.254.169.254/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "ftp://open.feishu.cn/hook",
      "file:///etc/passwd",
    ];
    for (const bad of blockedUrls) {
      expect(validateWebhookUrl(bad).ok).toBe(false);
    }

    const allowedUrls = [
      "https://open.feishu.cn/open-apis/bot/v2/hook/demo-token",
      "https://oapi.dingtalk.com/robot/send?access_token=demo",
      "https://bot.example.com/webhooks/agilecampus",
    ];
    for (const good of allowedUrls) {
      expect(validateWebhookUrl(good).ok).toBe(true);
    }
  });

  it("enforces per-user subscription isolation, secret redaction, and test delivery status write-back", async () => {
    clearAllWebhookEnv();
    const suffix = randomUUID().slice(0, 8);
    const [userA] = await db
      .insert(users)
      .values({
        name: `WebhookUserA-${suffix}`,
        email: `webhook-a-${suffix}@example.test`,
        passwordHash: "test-hash",
      })
      .returning();
    const [userB] = await db
      .insert(users)
      .values({
        name: `WebhookUserB-${suffix}`,
        email: `webhook-b-${suffix}@example.test`,
        passwordHash: "test-hash",
      })
      .returning();

    let teamAId: string | null = null;
    try {
      const [teamA] = await db
        .insert(teams)
        .values({ name: `WebhookTeamA-${suffix}`, inviteCode: `INV-${suffix}` })
        .returning();
      teamAId = teamA.id;
      await db.insert(teamMembers).values({
        teamId: teamA.id,
        userId: userA.id,
        role: "admin",
      });
      const [projectA] = await db
        .insert(projects)
        .values({ teamId: teamA.id, name: `WebhookProjectA-${suffix}` })
        .returning();

      // 1. Secret 脱敏：创建带 secret 的订阅，列表返回仅含 hasSecret 且不泄露明文
      const secretPlain = `top-secret-${suffix}`;
      const subA = await createUserWebhookSubscription(userA.id, {
        name: "A 的飞书群",
        channel: "feishu",
        webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/user-a-only",
        secret: secretPlain,
        events: ["proposal.created", "tasks.deadline_digest"],
      });
      const subB = await createUserWebhookSubscription(userB.id, {
        name: "B 的钉钉群",
        channel: "dingtalk",
        webhookUrl: "https://oapi.dingtalk.com/robot/send?access_token=user-b-only",
        events: ["proposal.created", "tasks.deadline_digest"],
      });

      const listA = await listUserWebhookSubscriptions(userA.id);
      expect(listA).toHaveLength(1);
      expect(listA[0].id).toBe(subA.id);
      expect(listA[0].hasSecret).toBe(true);
      expect("secret" in listA[0]).toBe(false);
      expect(JSON.stringify(listA)).not.toContain(secretPlain);

      // 越权防护：B 无法修改或删除 A 的订阅
      expect(await updateUserWebhookSubscription(userB.id, subA.id, { name: "越权改名" })).toBeNull();
      expect(await deleteUserWebhookSubscription(userB.id, subA.id)).toBe(false);
      expect(await testUserWebhookSubscription(userB.id, subA.id)).toBeNull();

      // 2. 跨用户推送隔离：项目 A 的提案绝不能推给非成员 B
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

      const deliveries = await dispatchProposalToUserSubscriptions("proposal.created", {
        ...sampleProposal,
        projectId: projectA.id,
        actorId: userA.id,
      });

      expect(deliveries).toHaveLength(1);
      expect(deliveries[0].subscriptionId).toBe(subA.id);
      expect(deliveries[0].userId).toBe(userA.id);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0][0])).toBe(
        "https://open.feishu.cn/open-apis/bot/v2/hook/user-a-only",
      );

      // 3. 测试发送状态回写（先成功 ok，再失败 error）
      fetchSpy.mockReset();
      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ code: 0 }), { status: 200 }));
      const okTest = await testUserWebhookSubscription(userA.id, subA.id);
      expect(okTest?.delivery.ok).toBe(true);
      expect(okTest?.subscription.lastStatus).toBe("ok");
      expect(okTest?.subscription.lastError).toBeNull();
      expect(okTest?.subscription.lastDeliveredAt).toBeTruthy();

      fetchSpy.mockResolvedValueOnce(new Response("bad gateway", { status: 502 }));
      const failTest = await testUserWebhookSubscription(userB.id, subB.id);
      expect(failTest?.delivery.ok).toBe(false);
      expect(failTest?.subscription.lastStatus).toBe("error");
      expect(failTest?.subscription.lastError).toBe("HTTP 502");
      expect(failTest?.subscription.lastDeliveredAt).toBeTruthy();
    } finally {
      if (teamAId) {
        await db.delete(teams).where(eq(teams.id, teamAId)).catch(() => {});
      }
      await db.delete(users).where(eq(users.id, userA.id)).catch(() => {});
      await db.delete(users).where(eq(users.id, userB.id)).catch(() => {});
    }
  });
});
