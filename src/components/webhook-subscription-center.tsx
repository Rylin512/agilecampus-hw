"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  SubscriptionChannel,
  SubscriptionEvent,
  WebhookSubscriptionView,
} from "@/lib/proposals/webhook-subscriptions";
import { useSiteOrigin } from "./mcp-hub";

const EXTERNAL_WEBHOOK_PATH = "/api/webhooks/external-agents";
const FEISHU_CALLBACK_PATH = "/api/webhooks/feishu/card-action";
const DINGTALK_CALLBACK_PATH = "/api/webhooks/dingtalk/card-action";
const DEADLINE_DIGEST_PATH = "/api/webhooks/deadline-digest";
const TOKEN_PLACEHOLDER = "<令牌明文>";

type WebhookSnippetTab = "curl" | "digest" | "payload";

const CHANNEL_OPTIONS: Array<{
  value: SubscriptionChannel;
  label: string;
  badge: string;
  placeholder: string;
}> = [
  {
    value: "feishu",
    label: "飞书群机器人",
    badge: "飞书",
    placeholder: "https://open.feishu.cn/open-apis/bot/v2/hook/...",
  },
  {
    value: "dingtalk",
    label: "钉钉群机器人",
    badge: "钉钉",
    placeholder: "https://oapi.dingtalk.com/robot/send?access_token=...",
  },
  {
    value: "external_bot",
    label: "通用外部 Bot",
    badge: "外部 Bot",
    placeholder: "https://your-bot.example.com/webhook",
  },
];

const EVENT_OPTIONS: Array<{
  value: SubscriptionEvent;
  label: string;
  hint: string;
}> = [
  { value: "proposal.created", label: "新提案提醒", hint: "项目出现待人工拍板提案时推送" },
  { value: "proposal.decided", label: "审批结果", hint: "提案被采纳、驳回或回滚时推送" },
  { value: "tasks.deadline_digest", label: "临期任务催办", hint: "每日逾期、今日与 24h 内截止任务汇总" },
];

const EVENT_LABEL_MAP: Record<SubscriptionEvent, string> = {
  "proposal.created": "新提案提醒",
  "proposal.decided": "审批结果",
  "tasks.deadline_digest": "临期任务催办",
};

const CHANNEL_BADGE_MAP: Record<SubscriptionChannel, string> = {
  feishu: "飞书",
  dingtalk: "钉钉",
  external_bot: "外部 Bot",
};

function CopyButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button type="button" onClick={copy} className="ac-btn-ghost shrink-0">
      {copied ? "已复制" : label}
    </button>
  );
}

function CodeBlock({ text, label = "复制" }: { text: string; label?: string }) {
  return (
    <div className="space-y-1.5">
      <div className="rounded-field bg-sunken p-3">
        <pre className="ac-scroll-hidden overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-ink">
          {text}
        </pre>
      </div>
      <div className="flex justify-end">
        <CopyButton text={text} label={label} />
      </div>
    </div>
  );
}

function formatDeliveredTime(iso: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function webhookPayloadSample() {
  return JSON.stringify(
    {
      action: "propose",
      provider: "grok_bot",
      projectId: "<项目 UUID>",
      title: "补充核心接口压测与降级预案",
      reasoning: "外部自治 Bot 巡检发现关键链路缺少压测基线，建议新增待审任务。",
      operations: [
        {
          kind: "create_task",
          title: "编写核心链路压测脚本并记录基线",
          priority: "high",
          dueDate: "2026-12-20",
        },
      ],
    },
    null,
    2,
  );
}

function webhookCurlSample(endpoint: string) {
  const compactPayload = JSON.stringify({
    action: "propose",
    provider: "grok_bot",
    projectId: "<PROJECT_UUID>",
    title: "补充核心接口压测与降级预案",
    reasoning: "外部自治 Bot 巡检建议新增待审任务。",
    operations: [
      {
        kind: "create_task",
        title: "编写核心链路压测脚本并记录基线",
        priority: "high",
        dueDate: "2026-12-20",
      },
    ],
  });
  return [
    `curl -sS -X POST "${endpoint}" \\`,
    `  -H "Authorization: Bearer ${TOKEN_PLACEHOLDER}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${compactPayload}'`,
  ].join("\n");
}

function deadlineDigestCurlSample(digestEndpoint: string) {
  return [
    `# 方式 A：使用个人访问令牌（仅查本人临期任务并推至本人订阅）`,
    `curl -sS -X POST "${digestEndpoint}" \\`,
    `  -H "Authorization: Bearer ${TOKEN_PLACEHOLDER}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{}'`,
    ``,
    `# 方式 B：服务器 Cron 定时触发（自动遍历所有开启临期催办的订阅用户隔离推送）`,
    `curl -sS -X POST "${digestEndpoint}" \\`,
    `  -H "X-AgileCampus-Cron-Secret: <EXTERNAL_AGENT_WEBHOOK_SECRET>" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{}'`,
  ].join("\n");
}

export function WebhookSubscriptionCenter({ baseUrl }: { baseUrl: string }) {
  const origin = useSiteOrigin(baseUrl);
  const [subscriptions, setSubscriptions] = useState<WebhookSubscriptionView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [channel, setChannel] = useState<SubscriptionChannel>("feishu");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [events, setEvents] = useState<SubscriptionEvent[]>([
    "proposal.created",
    "proposal.decided",
    "tasks.deadline_digest",
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    id: string;
    ok: boolean;
    message: string;
  } | null>(null);

  const [snippetTab, setSnippetTab] = useState<WebhookSnippetTab>("curl");

  const endpoint = `${origin}${EXTERNAL_WEBHOOK_PATH}`;
  const feishuCallback = `${origin}${FEISHU_CALLBACK_PATH}`;
  const dingtalkCallback = `${origin}${DINGTALK_CALLBACK_PATH}`;
  const digestEndpoint = `${origin}${DEADLINE_DIGEST_PATH}`;

  const curlText = useMemo(() => webhookCurlSample(endpoint), [endpoint]);
  const digestText = useMemo(() => deadlineDigestCurlSample(digestEndpoint), [digestEndpoint]);
  const payloadText = useMemo(() => webhookPayloadSample(), []);

  const activeSnippet =
    snippetTab === "curl"
      ? { text: curlText, label: "复制 cURL" }
      : snippetTab === "digest"
        ? { text: digestText, label: "复制临期推送 cURL" }
        : { text: payloadText, label: "复制 JSON" };

  const selectedChannelOption =
    CHANNEL_OPTIONS.find((item) => item.value === channel) ?? CHANNEL_OPTIONS[0];

  const fetchSubscriptions = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/settings/webhooks", { cache: "no-store" });
      const data = (await res.json()) as {
        subscriptions?: WebhookSubscriptionView[];
        error?: string;
      };
      if (!res.ok) {
        setLoadError(data.error ?? "加载订阅列表失败");
      } else {
        setSubscriptions(data.subscriptions ?? []);
      }
    } catch {
      setLoadError("网络异常，无法加载个人订阅列表");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings/webhooks", { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json()) as {
          subscriptions?: WebhookSubscriptionView[];
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(data.error ?? "加载订阅列表失败");
        } else {
          setSubscriptions(data.subscriptions ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadError("网络异常，无法加载个人订阅列表");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function toggleEvent(ev: SubscriptionEvent) {
    setEvents((prev) =>
      prev.includes(ev) ? prev.filter((item) => item !== ev) : [...prev, ev],
    );
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setFormError("请填写订阅名称");
      return;
    }
    if (!webhookUrl.trim()) {
      setFormError("请填写 Webhook 地址");
      return;
    }
    if (events.length === 0) {
      setFormError("请至少勾选一个接收事件");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/settings/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          channel,
          webhookUrl: webhookUrl.trim(),
          secret: secret.trim() || undefined,
          events,
        }),
      });
      const data = (await res.json()) as {
        subscription?: WebhookSubscriptionView;
        error?: string;
      };
      if (!res.ok || !data.subscription) {
        setFormError(data.error ?? "创建订阅失败，请检查配置");
        return;
      }
      setSubscriptions((prev) => [data.subscription!, ...prev]);
      setName("");
      setWebhookUrl("");
      setSecret("");
      setEvents(["proposal.created", "proposal.decided", "tasks.deadline_digest"]);
      setShowForm(false);
    } catch {
      setFormError("网络异常，请重试");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleEnabled(sub: WebhookSubscriptionView) {
    setBusyId(sub.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/settings/webhooks/${sub.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !sub.enabled }),
      });
      const data = (await res.json()) as {
        subscription?: WebhookSubscriptionView;
        error?: string;
      };
      if (res.ok && data.subscription) {
        setSubscriptions((prev) =>
          prev.map((item) => (item.id === sub.id ? data.subscription! : item)),
        );
      } else {
        setFeedback({ id: sub.id, ok: false, message: data.error ?? "切换状态失败" });
      }
    } catch {
      setFeedback({ id: sub.id, ok: false, message: "网络异常，请重试" });
    } finally {
      setBusyId(null);
    }
  }

  async function handleTest(sub: WebhookSubscriptionView) {
    setTestingId(sub.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/settings/webhooks/${sub.id}/test`, {
        method: "POST",
      });
      const data = (await res.json()) as {
        ok?: boolean;
        status?: number | null;
        error?: string | null;
        subscription?: WebhookSubscriptionView;
      };
      if (data.subscription) {
        setSubscriptions((prev) =>
          prev.map((item) => (item.id === sub.id ? data.subscription! : item)),
        );
      }
      if (res.ok && data.ok) {
        setFeedback({
          id: sub.id,
          ok: true,
          message: `测试卡片发送成功（HTTP ${data.status ?? 200}）`,
        });
      } else {
        setFeedback({
          id: sub.id,
          ok: false,
          message: `测试发送失败：${data.error ?? "请检查地址与加签密钥"}`,
        });
      }
    } catch {
      setFeedback({ id: sub.id, ok: false, message: "测试请求网络异常" });
    } finally {
      setTestingId(null);
    }
  }

  async function handleDelete(sub: WebhookSubscriptionView) {
    setBusyId(sub.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/settings/webhooks/${sub.id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setSubscriptions((prev) => prev.filter((item) => item.id !== sub.id));
      } else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setFeedback({ id: sub.id, ok: false, message: data.error ?? "删除失败" });
      }
    } catch {
      setFeedback({ id: sub.id, ok: false, message: "网络异常，请重试" });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="ac-card space-y-5 p-5" data-tutorial="external-webhook">
      {/* 顶部标题与添加按钮 */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-4 w-4 shrink-0 text-primary"
            >
              <path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" />
              <path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06" />
              <path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8" />
            </svg>
            <h3 className="font-display text-base font-semibold text-ink">
              个人推送与外部 Bot 订阅中心
            </h3>
            <span className="ac-badge bg-primary-soft text-primary">按账号隔离</span>
          </div>
          <p className="text-sm text-ink-soft">
            自助绑定你自己的飞书群机器人、钉钉群机器人或外部自治 Bot。提案提醒仅推送给你参与项目的成员，临期任务催办严格隔离至本人任务。
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setShowForm((prev) => !prev);
            setFormError(null);
          }}
          className="ac-btn inline-flex shrink-0 items-center gap-1.5"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-3.5 w-3.5"
          >
            {showForm ? (
              <path d="M18 6 6 18M6 6l12 12" />
            ) : (
              <path d="M12 5v14M5 12h14" />
            )}
          </svg>
          <span>{showForm ? "收起表单" : "添加订阅"}</span>
        </button>
      </div>

      {/* 新增订阅表单 */}
      {showForm && (
        <form
          onSubmit={handleCreate}
          className="space-y-4 rounded-field border border-line bg-sunken p-4"
        >
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-ink">推送渠道</span>
            <div className="flex flex-wrap gap-2">
              {CHANNEL_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setChannel(opt.value)}
                  className={`ac-badge cursor-pointer ${
                    channel === opt.value
                      ? "bg-primary-soft text-primary"
                      : "bg-surface text-ink-soft"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-ink">订阅名称</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：我的飞书科研测试群"
                maxLength={80}
                className="ac-field"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-ink">
                加签密钥 <span className="font-normal text-ink-faint">（可选，保存后脱敏不回显）</span>
              </span>
              <input
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="飞书/钉钉加签密钥或 HMAC Secret"
                maxLength={500}
                autoComplete="new-password"
                className="ac-field font-mono"
              />
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-ink">Webhook 地址</span>
            <input
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder={selectedChannelOption.placeholder}
              maxLength={2000}
              className="ac-field font-mono text-xs"
            />
          </label>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-ink">接收事件</span>
            <div className="grid gap-2 sm:grid-cols-3">
              {EVENT_OPTIONS.map((ev) => {
                const checked = events.includes(ev.value);
                return (
                  <label
                    key={ev.value}
                    className={`flex cursor-pointer items-start gap-2 rounded-field border px-3 py-2 text-xs transition-colors ${
                      checked
                        ? "border-primary/40 bg-primary-soft/60 text-ink"
                        : "border-line bg-surface text-ink-soft"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleEvent(ev.value)}
                      className="mt-0.5 accent-primary"
                    />
                    <span className="space-y-0.5">
                      <span className="block font-medium text-ink">{ev.label}</span>
                      <span className="block text-[11px] leading-snug text-ink-faint">
                        {ev.hint}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {formError && (
            <p className="rounded-field bg-high-soft px-3 py-2 text-xs text-high">{formError}</p>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setFormError(null);
              }}
              className="ac-btn-ghost"
            >
              取消
            </button>
            <button type="submit" disabled={submitting} className="ac-btn">
              {submitting ? "保存中…" : "保存订阅"}
            </button>
          </div>
        </form>
      )}

      {/* 订阅列表 */}
      <div className="space-y-2.5">
        {loading ? (
          <div className="rounded-field bg-sunken px-4 py-6 text-center text-xs text-ink-faint">
            正在加载你的订阅渠道…
          </div>
        ) : loadError ? (
          <div className="flex items-center justify-between rounded-field bg-high-soft px-4 py-3 text-xs text-high">
            <span>{loadError}</span>
            <button type="button" onClick={() => void fetchSubscriptions()} className="ac-btn-ghost">
              重试
            </button>
          </div>
        ) : subscriptions.length === 0 ? (
          <div className="rounded-field border border-dashed border-line bg-sunken/60 px-4 py-6 text-center">
            <p className="text-sm text-ink-soft">尚未绑定个人推送渠道</p>
            <p className="mt-1 text-xs text-ink-faint">
              点击右上角「添加订阅」绑定你的飞书、钉钉或外部 Bot，支持一键发送测试卡片验证连通性。
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {subscriptions.map((sub) => {
              const isBusy = busyId === sub.id;
              const isTesting = testingId === sub.id;
              const rowFeedback = feedback?.id === sub.id ? feedback : null;
              return (
                <li
                  key={sub.id}
                  className="space-y-2.5 rounded-field border border-line bg-sunken/70 p-3.5"
                >
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="ac-badge bg-primary-soft text-primary">
                          {CHANNEL_BADGE_MAP[sub.channel]}
                        </span>
                        <span className="font-medium text-ink">{sub.name}</span>
                        {sub.hasSecret && (
                          <span className="ac-badge bg-surface text-ink-faint">已配置加签</span>
                        )}
                        {!sub.enabled && (
                          <span className="ac-badge bg-surface text-ink-faint">已停用</span>
                        )}
                      </div>
                      <p className="truncate font-mono text-xs text-ink-faint" title={sub.webhookUrl}>
                        {sub.webhookUrl}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {sub.events.map((ev) => (
                          <span key={ev} className="ac-badge bg-surface text-ink-soft">
                            {EVENT_LABEL_MAP[ev] ?? ev}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleEnabled(sub)}
                        aria-pressed={sub.enabled}
                        className={`ac-btn-ghost text-xs ${
                          sub.enabled ? "text-primary" : "text-ink-faint"
                        }`}
                      >
                        {sub.enabled ? "停用" : "启用"}
                      </button>
                      <button
                        type="button"
                        disabled={isTesting || isBusy}
                        onClick={() => void handleTest(sub)}
                        className="ac-btn-ghost text-xs"
                      >
                        {isTesting ? "发送中…" : "发送测试"}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDelete(sub)}
                        className="ac-btn-ghost text-xs text-high"
                      >
                        删除
                      </button>
                    </div>
                  </div>

                  {/* 最近投递状态 */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      {sub.lastStatus === "ok" ? (
                        <span className="ac-badge bg-done/12 text-done">最近投递成功</span>
                      ) : sub.lastStatus === "error" ? (
                        <span className="ac-badge bg-high-soft text-high">
                          投递异常{sub.lastError ? ` · ${sub.lastError}` : ""}
                        </span>
                      ) : (
                        <span className="text-ink-faint">尚未投递</span>
                      )}
                      {sub.lastDeliveredAt && (
                        <span className="text-ink-faint">
                          {formatDeliveredTime(sub.lastDeliveredAt)}
                        </span>
                      )}
                    </div>

                    {rowFeedback && (
                      <span className={rowFeedback.ok ? "text-done" : "text-high"}>
                        {rowFeedback.message}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* 底部折叠态：入站回调地址与开发者接入文档 */}
      <details className="group border-t border-line pt-4" data-tutorial="webhook-integration">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 select-none text-xs font-medium text-ink-soft transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
          <span className="inline-flex items-center gap-1.5">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-3.5 w-3.5 text-primary"
            >
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
            </svg>
            <span>入站回调地址与开发者接入文档（cURL / 飞书与钉钉回调 URL）</span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 text-ink-faint">
            <span className="group-open:hidden">展开</span>
            <span className="hidden group-open:inline">收起</span>
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-4 w-4 transition-transform duration-200 group-open:rotate-180"
            >
              <path d="m6 8 4 4 4-4" />
            </svg>
          </span>
        </summary>

        <div className="mt-4 space-y-4">
          <div className="space-y-3">
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-ink-soft">
                通用外部 Bot 入站 Endpoint（GET 自描述 · POST 提案 / 审批回调）
              </span>
              <div className="flex items-stretch gap-2">
                <code className="min-w-0 flex-1 overflow-x-auto rounded-field bg-sunken px-3 py-2 font-mono text-xs text-ink">
                  {endpoint}
                </code>
                <CopyButton text={endpoint} />
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-ink-soft">
                  飞书卡片审批回调（支持 url_verification）
                </span>
                <div className="flex items-stretch gap-2">
                  <code className="min-w-0 flex-1 overflow-x-auto rounded-field bg-sunken px-3 py-2 font-mono text-xs text-ink">
                    {feishuCallback}
                  </code>
                  <CopyButton text={feishuCallback} />
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-medium text-ink-soft">
                  钉钉审批回调（HMAC-SHA256 验签）
                </span>
                <div className="flex items-stretch gap-2">
                  <code className="min-w-0 flex-1 overflow-x-auto rounded-field bg-sunken px-3 py-2 font-mono text-xs text-ink">
                    {dingtalkCallback}
                  </code>
                  <CopyButton text={dingtalkCallback} />
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-ink-soft">
                今日待办 / 临期任务定时推送触发接口（POST · Bearer PAT 或 Cron Secret）
              </span>
              <div className="flex items-stretch gap-2">
                <code className="min-w-0 flex-1 overflow-x-auto rounded-field bg-sunken px-3 py-2 font-mono text-xs text-ink">
                  {digestEndpoint}
                </code>
                <CopyButton text={digestEndpoint} />
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div role="tablist" aria-label="Webhook 调用示例" className="flex flex-wrap gap-2">
              <button
                type="button"
                role="tab"
                aria-selected={snippetTab === "curl"}
                onClick={() => setSnippetTab("curl")}
                className={`ac-badge cursor-pointer ${
                  snippetTab === "curl"
                    ? "bg-primary-soft text-primary"
                    : "bg-sunken text-ink-soft"
                }`}
              >
                提案 cURL 示例
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={snippetTab === "digest"}
                onClick={() => setSnippetTab("digest")}
                className={`ac-badge cursor-pointer ${
                  snippetTab === "digest"
                    ? "bg-primary-soft text-primary"
                    : "bg-sunken text-ink-soft"
                }`}
              >
                每日临期推送 cURL
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={snippetTab === "payload"}
                onClick={() => setSnippetTab("payload")}
                className={`ac-badge cursor-pointer ${
                  snippetTab === "payload"
                    ? "bg-primary-soft text-primary"
                    : "bg-sunken text-ink-soft"
                }`}
              >
                JSON Payload
              </button>
            </div>
            <CodeBlock text={activeSnippet.text} label={activeSnippet.label} />
          </div>

          <div className="space-y-1.5 rounded-field bg-sunken p-3.5 text-xs text-ink-soft">
            <p className="font-medium text-ink">服务端环境变量兜底说明</p>
            <p>
              优先使用上方个人数据库订阅；未配置个人订阅时，系统仍兼容{" "}
              <code className="font-mono">EXTERNAL_AGENT_WEBHOOK_URL</code>、
              <code className="font-mono">FEISHU_WEBHOOK_URL</code> 与{" "}
              <code className="font-mono">DINGTALK_WEBHOOK_URL</code> 兜底推送。
            </p>
          </div>
        </div>
      </details>
    </section>
  );
}
