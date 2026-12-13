"use client";

import { useEffect, useActionState, useRef, useState } from "react";
import { ConfirmDangerDialog } from "@/components/confirm-danger-dialog";
import type { TokenExecutionMode, TokenScope } from "@/lib/proposals/types";
import {
  createTokenAction,
  deleteTokenAction,
  revokeTokenAction,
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
  /** 新令牌与「恢复默认」时勾选的权限域 */
  defaultScopes: TokenScope[];
};

// 执行模式决定令牌下的写工具怎么生效（见 lib/mcp/catalog.ts 的 effectFor）
const EXECUTION_MODES: Array<{ value: TokenExecutionMode; label: string; hint: string }> = [
  { value: "ghost_review", label: "幽灵审阅", hint: "写操作只生成待你拍板的提案，不直接落库" },
  { value: "direct", label: "直接写入", hint: "受信任的脚本：写操作立即生效" },
];

export function TokenManager({ tokens, scopeLabels, defaultScopes }: Props) {
  const [state, formAction, pending] = useActionState<CreateTokenState, FormData>(
    createTokenAction,
    null,
  );
  const justCreated = state && "token" in state ? state : null;
  const error = state && "error" in state ? state.error : null;
  const [editingId, setEditingId] = useState<string | null>(null);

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

        <ExecutionModeFields inset="bg-sunken" />
        <div className="space-y-2">
          <ScopeFields scopeLabels={scopeLabels} defaultScopes={defaultScopes} inset="bg-sunken" />
          <p className="text-xs leading-relaxed text-ink-faint">
            高危操作（删除 / 解散 / 清空等）默认不勾选；幽灵审阅模式下，高危动作无论如何都不会执行。
          </p>
        </div>

        {error && <p className="text-sm text-high">{error}</p>}
      </form>

      {/* 明文只显一次 */}
      {justCreated && <RevealBox token={justCreated.token} name={justCreated.name} />}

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
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-ink">{t.name}</span>
                      {t.revoked ? (
                        <span className="ac-badge bg-low-soft text-low">已撤销</span>
                      ) : (
                        <>
                          <span className="ac-badge bg-done/12 text-done">生效中</span>
                          {/* 幽灵审阅是要被看见的默认态，用强调色；直接写入退为中性，免得两种主题下都跟它撞色 */}
                          <span
                            className={`ac-badge ${
                              t.executionMode === "ghost_review"
                                ? "bg-accent-soft text-accent"
                                : "bg-sunken text-ink-soft"
                            }`}
                          >
                            {t.executionMode === "ghost_review" ? "幽灵审阅" : "直接写入"}
                          </span>
                        </>
                      )}
                    </div>
                    <p className="text-xs text-ink-faint">
                      创建于 {t.createdAtLabel}
                      {t.lastUsedLabel ? ` · 最近使用 ${t.lastUsedLabel}` : " · 从未使用"}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {t.scopes.length === 0 ? (
                        <span className="text-xs text-ink-faint">未授予任何权限域</span>
                      ) : (
                        t.scopes.map((scope) => (
                          <span
                            key={scope}
                            className={`ac-badge ${
                              scope === "destructive"
                                ? "bg-high-soft text-high"
                                : "bg-sunken text-ink-soft"
                            }`}
                          >
                            {scopeLabelOf(scopeLabels, scope)}
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    {!t.revoked && (
                      <button
                        type="button"
                        onClick={() => setEditingId(editingId === t.id ? null : t.id)}
                        className="ac-btn-ghost"
                      >
                        调整策略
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

                {editingId === t.id && !t.revoked && (
                  <TokenPolicyEditor
                    token={t}
                    scopeLabels={scopeLabels}
                    onCancel={() => setEditingId(null)}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function scopeLabelOf(scopeLabels: Props["scopeLabels"], scope: TokenScope) {
  return scopeLabels.find((s) => s.value === scope)?.label ?? scope;
}

// 两个非受控的字段组：选中的值随所在表单提交，服务端 action 统一解析。
// inset 区分底色——生成表单直接落在卡片上用雾灰，编辑表单本身已在雾灰底上则改用卡片白。
type FieldSurface = "bg-sunken" | "bg-surface";

function ExecutionModeFields({
  defaultMode = "ghost_review",
  inset,
}: {
  defaultMode?: TokenExecutionMode;
  inset: FieldSurface;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-ink">执行模式</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {EXECUTION_MODES.map((mode) => (
          <label
            key={mode.value}
            className={`flex cursor-pointer items-start gap-2.5 rounded-field px-3 py-2.5 transition-colors has-checked:bg-primary-soft ${inset}`}
          >
            <input
              type="radio"
              name="executionMode"
              value={mode.value}
              defaultChecked={mode.value === defaultMode}
              className="mt-1 accent-primary"
            />
            <span>
              <span className="block text-sm font-medium text-ink">{mode.label}</span>
              <span className="block text-xs leading-relaxed text-ink-faint">{mode.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function ScopeFields({
  scopeLabels,
  defaultScopes,
  inset,
}: {
  scopeLabels: Props["scopeLabels"];
  defaultScopes: TokenScope[];
  inset: FieldSurface;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-ink">权限域</legend>
      <div className="flex flex-wrap gap-2">
        {scopeLabels.map(({ value, label }) => (
          <label
            key={value}
            className={`ac-badge cursor-pointer text-ink-soft transition-colors has-checked:bg-primary-soft has-checked:text-primary ${inset}`}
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

// 已有令牌的策略编辑：改执行模式 / 权限域。保存后页面重渲染，编辑区自动收起。
function TokenPolicyEditor({
  token,
  scopeLabels,
  onCancel,
}: {
  token: TokenRow;
  scopeLabels: Props["scopeLabels"];
  onCancel: () => void;
}) {
  const [state, formAction, pending] = useActionState<TokenPolicyState, FormData>(
    updateTokenPolicyAction,
    null,
  );
  const error = state && "error" in state ? state.error : null;

  useEffect(() => {
    if (state && "ok" in state) onCancel();
  }, [state, onCancel]);

  return (
    <form action={formAction} className="space-y-3 rounded-field bg-sunken p-4">
      <input type="hidden" name="id" value={token.id} />
      <ExecutionModeFields defaultMode={token.executionMode} inset="bg-surface" />
      <ScopeFields scopeLabels={scopeLabels} defaultScopes={token.scopes} inset="bg-surface" />
      {error && <p className="text-sm text-high">{error}</p>}
      <div className="flex gap-2">
        <button disabled={pending} className="ac-btn">
          {pending ? "保存中…" : "保存策略"}
        </button>
        <button type="button" onClick={onCancel} className="ac-btn-ghost">
          取消
        </button>
      </div>
    </form>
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

function RevealBox({ token, name }: { token: string; name: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="rounded-card border border-accent/40 bg-accent-soft p-5">
      <div className="flex items-center gap-2">
        <span className="ac-badge bg-accent/15 text-accent">令牌已生成</span>
        <span className="text-sm font-medium text-ink">{name}</span>
      </div>
      <p className="mt-2 text-sm text-ink-soft">
        请立即复制并妥善保存——<strong className="text-ink">此明文只显示这一次</strong>，离开本页后无法再次查看。
      </p>
      <div className="mt-3 flex items-stretch gap-2">
        <code className="min-w-0 flex-1 overflow-x-auto rounded-field border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink">
          {token}
        </code>
        <button onClick={copy} className="ac-btn whitespace-nowrap" type="button">
          {copied ? "已复制 ✓" : "复制"}
        </button>
      </div>
    </div>
  );
}
