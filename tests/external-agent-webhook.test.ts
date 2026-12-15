import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/webhooks/external-agents/route";
import {
  emitProposalWebhook,
  signWebhookPayload,
  verifyWebhookSignature,
} from "@/lib/proposals/outbound-webhook";
import type { ProposalView } from "@/lib/proposals/types";

const ORIGINAL_WEBHOOK_URL = process.env.EXTERNAL_AGENT_WEBHOOK_URL;
const ORIGINAL_WEBHOOK_SECRET = process.env.EXTERNAL_AGENT_WEBHOOK_SECRET;

function restoreEnv() {
  if (ORIGINAL_WEBHOOK_URL === undefined) {
    delete process.env.EXTERNAL_AGENT_WEBHOOK_URL;
  } else {
    process.env.EXTERNAL_AGENT_WEBHOOK_URL = ORIGINAL_WEBHOOK_URL;
  }
  if (ORIGINAL_WEBHOOK_SECRET === undefined) {
    delete process.env.EXTERNAL_AGENT_WEBHOOK_SECRET;
  } else {
    process.env.EXTERNAL_AGENT_WEBHOOK_SECRET = ORIGINAL_WEBHOOK_SECRET;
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
    delete process.env.EXTERNAL_AGENT_WEBHOOK_URL;
    delete process.env.EXTERNAL_AGENT_WEBHOOK_SECRET;

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(() => emitProposalWebhook("proposal.created", sampleProposal)).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("dispatches signed outbound webhook and silently swallows network failures", async () => {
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
});
