"use client";

import { useCallback, useEffect, useActionState, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFormStatus } from "react-dom";
import { ConfirmDangerDialog } from "@/components/confirm-danger-dialog";
import { CopyButton, McpConfigTabs, TOKEN_PLACEHOLDER, useSiteOrigin } from "@/components/mcp-hub";
import type { TokenExecutionMode, TokenScope } from "@/lib/proposals/types";
import {
  createTokenAction,
  deleteTokenAction,
  revokeTokenAction,
  setTokenExecutionModeAction,
  updateTokenPolicyAction,
  type CreateTokenState,
  type TokenPolicyState,
} from "./actions";

export interface TokenRow {
  id: string;
  name: string;
  createdAtLabel: string;
  lastUsedLabel: string | null;
  revoked: boolean;
  executionMode: TokenExecutionMode;
  scopes: TokenScope[];
}

type Props = {
  tokens: TokenRow[];
  /** 权限域中文名，按 TOKEN_SCOPES 的顺序；由页面从服务端传入 */
  scopeLabels: Array<{ value: TokenScope; label: string }>;
  /** 新令牌默认勾选的权限域 */
  defaultScopes: TokenScope[];
  /** 站点对外地址的兜底值（AGILECAMPUS_URL）；浏览器里一律以当前站点为准 */
  baseUrl: string;
};

// 执行模式决定令牌下的写工具怎么生效（见 lib/mcp/catalog.ts 的 effectFor）
const EXECUTION_MODES: Array<{ value: TokenExecutionMode; label: string; hint: string }> = [
  { value: "ghost_review", label: "幽灵审阅", hint: "写操作只生成待你拍板的提案，不直接落库" },
  { value: "direct", label: "直写", hint: "受信任的脚本，写操作立即生效" },
];

const MODE_LABEL: Record<TokenExecutionMode, string> = {
  ghost_review: "幽灵审阅",
  direct: "直写",
};

export function TokenManager({ tokens, scopeLabels, defaultScopes, baseUrl }: Props) {
  const origin = useSiteOrigin(baseUrl);
  const [state, formAction, pending] = useActionState<CreateTokenState, FormData>(
    createTokenAction,
    null,
  );
  const justCreated = state && "token" in state ? state : null;
  const error = state && "error" in state ? state.error : null;
  const [configId, setConfigId] = useState<string | null>(null);
  const closeConfig = useCallback(() => setConfigId(null), []);
  // 正在配置的令牌若被撤销，抽屉随之收起
  const configToken = tokens.find((t) => t.id === configId && !t.revoked) ?? null;

  return (
    <div className="space-y-6">
      {/* 生成新令牌 */}
      <form action={formAction} className="ac-card space-y-4 p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-base font-semibold text-ink">生成新令牌</h2>
          <span className="text-xs text-ink-faint">供 MCP 客户端与外部程序使用</span>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            name="name"
            placeholder="令牌名称，如「我的 Claude Code」"
            className="ac-field sm:flex-1"
            maxLength={64}
          />
          <button disabled={pending} className="ac-btn whitespace-nowrap">
            {pending ? "生成中…" : "生成令牌"}
          </button>
        </div>

        <div className="space-y-3 rounded-field bg-sunken p-4">
          <ExecutionModeSwitch />
          <ScopeFields scopeLabels={scopeLabels} defaultScopes={defaultScopes} />
          <p className="text-xs leading-relaxed text-ink-faint">
            高危操作（删除 / 解散 / 清空等）默认不勾选；幽灵审阅模式下，高危动作无论如何都不会执行。
            令牌名称会出现在它提交的提案上（「令牌名称 via MCP」），起个认得出来的名字。
          </p>
        </div>

        {error && <p className="text-sm text-high">{error}</p>}
      </form>

      {/* 明文只显一次；顺带给齐四种客户端的接入配置 */}
      {justCreated && (
        <RevealBox token={justCreated.token} name={justCreated.name} endpoint={`${origin}/api/mcp`} />
      )}

      {/* 令牌列表 */}
      <div className="ac-card overflow-hidden">
        <div className="border-b border-line px-5 py-3">
          <h2 className="font-display text-base font-semibold text-ink">我的令牌</h2>
        </div>
        {tokens.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-ink-soft">
            尚无令牌——生成一个，即可让 Claude Code 等外部程序以你的身份读写。
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {tokens.map((t) => (
              <li key={t.id} className="space-y-3 px-5 py-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-ink">{t.name}</span>
                      {t.revoked ? (
                        <span className="ac-badge bg-low-soft text-low">已撤销</span>
                      ) : (
                        <span className="ac-badge bg-done/12 text-done">生效中</span>
                      )}
                    </div>
                    <p className="text-xs text-ink-faint">
                      创建于 {t.createdAtLabel}
                      {t.lastUsedLabel ? ` · 最近使用 ${t.lastUsedLabel}` : " · 从未使用"}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    {!t.revoked && (
                      <button
                        type="button"
                        onClick={() => setConfigId(t.id)}
                        aria-label={`配置令牌「${t.name}」`}
                        className="ac-btn-ghost"
                      >
                        配置
                      </button>
                    )}
                    {!t.revoked ? (
                      <form action={revokeTokenAction}>
                        <input type="hidden" name="id" value={t.id} />
                        <button className="ac-btn-ghost text-high hover:border-high hover:text-high">
                          撤销
                        </button>
                      </form>
                    ) : (
                      <DeleteTokenButton id={t.id} name={t.name} />
                    )}
                  </div>
                </div>

                {/* 生效中的令牌：模式开关即时生效，权限域在「配置」里调整 */}
                {!t.revoked && (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                    <ModeSwitchForm token={t} />
                    <div className="flex flex-wrap gap-1.5">
                      {t.scopes.length === 0 ? (
                        <span className="text-xs text-ink-faint">未授予任何权限域</span>
                      ) : (
                        t.scopes.map((scope) => (
                          <span
                            key={scope}
                            className={`ac-badge ${
                              scope === "destructive" ? "bg-high-soft text-high" : "bg-surface text-ink-soft"
                            }`}
                          >
                            {scopeLabelOf(scopeLabels, scope)}
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {configToken && (
        <TokenConfigDrawer
          token={configToken}
          scopeLabels={scopeLabels}
          endpoint={`${origin}/api/mcp`}
          onClose={closeConfig}
        />
      )}
    </div>
  );
}

function scopeLabelOf(scopeLabels: Props["scopeLabels"], scope: TokenScope) {
  return scopeLabels.find((s) => s.value === scope)?.label ?? scope;
}

// 表单里的模式开关：两个单选做成胶囊分段，选中的值随所在表单提交，服务端 action 统一解析。
function ExecutionModeSwitch({ defaultMode = "ghost_review" }: { defaultMode?: TokenExecutionMode }) {
  return (
    <div className="space-y-1.5">
      <div role="radiogroup" aria-label="执行模式" className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-ink">执行模式</span>
        <div className="inline-flex rounded-full border border-line bg-surface p-0.5 text-xs">
          {EXECUTION_MODES.map((mode) => (
            <label key={mode.value} className="cursor-pointer">
              <input
                type="radio"
                name="executionMode"
                value={mode.value}
                defaultChecked={mode.value === defaultMode}
                className="peer sr-only"
              />
              <span className="block rounded-full px-3.5 py-1 font-medium text-ink-soft transition-colors hover:text-ink peer-checked:bg-primary peer-checked:text-white peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary">
                {mode.label}
              </span>
            </label>
          ))}
        </div>
      </div>
      <p className="text-xs leading-relaxed text-ink-faint">
        {EXECUTION_MODES.map((mode) => `${mode.label}：${mode.hint}`).join("；")}。
      </p>
    </div>
  );
}

// 权限域勾选：非受控的复选框，勾选的值随所在表单提交。
function ScopeFields({
  scopeLabels,
  defaultScopes,
}: {
  scopeLabels: Props["scopeLabels"];
  defaultScopes: TokenScope[];
}) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium text-ink">权限域</legend>
      <div className="flex flex-wrap gap-2">
        {scopeLabels.map(({ value, label }) => (
          <label
            key={value}
            className={`ac-badge cursor-pointer bg-surface text-ink-soft transition-colors has-checked:text-primary ${
              value === "destructive" ? "has-checked:bg-high-soft has-checked:text-high" : "has-checked:bg-primary-soft"
            }`}
          >
            <input
              type="checkbox"
              name="scopes"
              value={value}
              defaultChecked={defaultScopes.includes(value)}
              className="accent-primary"
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// 列表里的模式开关：点另一半就立即提交。只翻执行模式，权限域不动（表单里不带 scopes）。
function ModeSwitchForm({ token }: { token: TokenRow }) {
  return (
    <form
      action={setTokenExecutionModeAction}
      aria-label={`「${token.name}」的执行模式`}
      className="inline-flex shrink-0 items-center rounded-full border border-line bg-surface p-0.5 text-xs"
    >
      <input type="hidden" name="id" value={token.id} />
      {EXECUTION_MODES.map((mode) =>
        token.executionMode === mode.value ? (
          <span
            key={mode.value}
            aria-current="true"
            className="rounded-full bg-primary px-3.5 py-1 font-medium text-white"
          >
            {mode.label}
          </span>
        ) : (
          <button
            key={mode.value}
            type="submit"
            name="executionMode"
            value={mode.value}
            // title 只当悬停提示；无障碍名称另给，免得读屏把整句提示念成按钮名
            aria-label={`切换为${mode.label}`}
            title={mode.hint}
            className="rounded-full px-3.5 py-1 font-medium text-ink-soft transition-colors hover:text-ink"
          >
            {mode.label}
          </button>
        ),
      )}
      <SavePending />
    </form>
  );
}

function SavePending() {
  const { pending } = useFormStatus();
  return pending ? <span className="px-2 text-ink-faint">保存中…</span> : null;
}

// 令牌配置抽屉：接入配置（四种客户端的 MCP 配置，可一键复制）+ 执行模式与权限域。
// 用 Portal 挂到 document.body，免得被卡片的 transform / overflow 困住（同 ConfirmDangerDialog）。
// 关闭途径：关闭按钮 / 点遮罩 / Escape / 保存成功后自动收起。
function TokenConfigDrawer({
  token,
  scopeLabels,
  endpoint,
  onClose,
}: {
  token: TokenRow;
  scopeLabels: Props["scopeLabels"];
  endpoint: string;
  onClose: () => void;
}) {
  const [state, formAction, pending] = useActionState<TokenPolicyState, FormData>(
    updateTokenPolicyAction,
    null,
  );
  const error = state && "error" in state ? state.error : null;

  useEffect(() => {
    if (state && "ok" in state) onClose();
  }, [state, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-[90] flex justify-end">
      <div aria-hidden onClick={onClose} className="absolute inset-0 bg-black/40 backdrop-blur-sm" />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={`令牌配置：${token.name}`}
        className="ac-dialog-pop relative flex h-full w-full max-w-md flex-col rounded-none border border-line bg-surface shadow-pop sm:my-4 sm:mr-4 sm:h-[calc(100%-2rem)] sm:rounded-card"
      >
        <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-ink">令牌配置</h2>
            <p className="truncate text-sm text-ink-soft">
              {token.name} · {MODE_LABEL[token.executionMode]}
            </p>
          </div>
          <button type="button" onClick={onClose} className="ac-btn-ghost shrink-0">
            关闭
          </button>
        </header>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-4">
          <section className="space-y-2">
            <h3 className="font-display text-base font-semibold text-ink">接入配置</h3>
            <p className="text-xs leading-relaxed text-ink-faint">
              站点地址自动取自当前页面。令牌明文只在生成时显示一次，下面的配置用 {TOKEN_PLACEHOLDER}{" "}
              占位，粘贴后请换成你保存的明文。
            </p>
            <McpConfigTabs endpoint={endpoint} token={TOKEN_PLACEHOLDER} />
          </section>

          <section className="space-y-2 border-t border-line pt-4">
            <h3 className="font-display text-base font-semibold text-ink">执行模式与权限域</h3>
            <form action={formAction} className="space-y-3 rounded-field bg-sunken p-4">
              <input type="hidden" name="id" value={token.id} />
              <ExecutionModeSwitch defaultMode={token.executionMode} />
              <ScopeFields scopeLabels={scopeLabels} defaultScopes={token.scopes} />
              {error && <p className="text-sm text-high">{error}</p>}
              <div className="flex gap-2">
                <button disabled={pending} className="ac-btn">
                  {pending ? "保存中…" : "保存"}
                </button>
                <button type="button" onClick={onClose} className="ac-btn-ghost">
                  取消
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// 已撤销令牌的删除入口：删除不可恢复，故复用全站的危险操作确认弹窗。
// 弹窗挂在 body（Portal），确认后借表单引用提交服务端 action，成功后列表重渲染、该行消失。
function DeleteTokenButton({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  return (
    <>
      <form action={deleteTokenAction} ref={formRef}>
        <input type="hidden" name="id" value={id} />
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="ac-btn-ghost text-high hover:border-high hover:text-high"
        >
          删除
        </button>
      </form>
      <ConfirmDangerDialog
        open={open}
        title="删除令牌"
        confirmLabel="删除"
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          setOpen(false);
          formRef.current?.requestSubmit();
        }}
      >
        删除「{name}」？该令牌已撤销，删除后将从列表中移除且无法恢复。
      </ConfirmDangerDialog>
    </>
  );
}

function RevealBox({ token, name, endpoint }: { token: string; name: string; endpoint: string }) {
  return (
    <div className="space-y-4 rounded-card border border-accent/40 bg-accent-soft p-5">
      <div className="flex items-center gap-2">
        <span className="ac-badge bg-accent/15 text-accent">令牌已生成</span>
        <span className="text-sm font-medium text-ink">{name}</span>
      </div>
      <p className="text-sm text-ink-soft">
        请立即复制并妥善保存——<strong className="text-ink">此明文只显示这一次</strong>，离开本页后无法再次查看。
      </p>
      <div className="flex items-stretch gap-2">
        <code className="min-w-0 flex-1 overflow-x-auto rounded-field border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink">
          {token}
        </code>
        <CopyButton text={token} />
      </div>

      <div className="space-y-2 border-t border-line pt-4">
        <h3 className="text-sm font-medium text-ink">接入配置（已带入这枚令牌与站点地址）</h3>
        <McpConfigTabs endpoint={endpoint} token={token} />
      </div>
    </div>
  );
}
