"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getMockProjectProposals } from "@/lib/proposals/mock-fixtures";
import type {
  DecideProposalResponse,
  ProjectSseEvent,
  ProposalDecideAction,
  ProposalDecideChannel,
  ProposalView,
} from "@/lib/proposals/types";

export interface RollbackBannerState {
  proposalId: string;
  title: string;
  remainingSec: number;
  expiresAt: number;
}

export interface DecideResult {
  ok: boolean;
  data?: DecideProposalResponse;
  error?: string;
}

const ROLLBACK_WINDOW_MS = 30_000;

/** 检测当前 URL 是否带 ?demoGhosts=1（客户端安全读取，避免 SSR/Suspense 限制） */
export function isDemoGhostsEnabled(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("demoGhosts") === "1";
}

function upsertProposal(list: ProposalView[], incoming: ProposalView): ProposalView[] {
  const idx = list.findIndex((p) => p.id === incoming.id);
  if (idx === -1) return [incoming, ...list];
  const next = list.slice();
  next[idx] = incoming;
  return next;
}

export function useProjectProposals(projectId: string) {
  const router = useRouter();
  const [proposals, setProposals] = useState<ProposalView[]>([]);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [isDemo, setIsDemo] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [rollbackState, setRollbackState] = useState<RollbackBannerState | null>(null);
  const proposalsRef = useRef<ProposalView[]>([]);

  useEffect(() => {
    proposalsRef.current = proposals;
  }, [proposals]);

  // 30 秒可回滚倒计时
  useEffect(() => {
    if (!rollbackState) return;
    const tick = () => {
      const leftMs = rollbackState.expiresAt - Date.now();
      if (leftMs <= 0) {
        setRollbackState(null);
      } else {
        setRollbackState((prev) =>
          prev
            ? { ...prev, remainingSec: Math.max(1, Math.ceil(leftMs / 1000)) }
            : null,
        );
      }
    };
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [rollbackState]);

  // 初始化拉取 + SSE 实时订阅（支持 ?demoGhosts=1 与接口 404 静默降级）
  useEffect(() => {
    let cancelled = false;
    let es: EventSource | null = null;

    const handleSsePayload = (raw: string) => {
      try {
        const evt = JSON.parse(raw) as ProjectSseEvent;
        if (!evt || typeof evt !== "object") return;
        if (evt.type === "ping") {
          setConnected(true);
          return;
        }
        if (
          (evt.type === "proposal.created" ||
            evt.type === "proposal.updated" ||
            evt.type === "proposal.decided") &&
          evt.proposal
        ) {
          setProposals((prev) => upsertProposal(prev, evt.proposal));
        }
      } catch {
        // 忽略非 JSON 心跳或注释帧
      }
    };

    const connectSse = () => {
      if (cancelled || typeof EventSource === "undefined") return;
      try {
        es = new EventSource(`/api/projects/${encodeURIComponent(projectId)}/events`);
        es.onopen = () => {
          if (!cancelled) setConnected(true);
        };
        es.onmessage = (e) => {
          if (!cancelled && typeof e.data === "string") handleSsePayload(e.data);
        };
        // 兼容命名事件格式（event: proposal.created 等）
        const namedTypes = [
          "proposal.created",
          "proposal.updated",
          "proposal.decided",
          "ping",
        ] as const;
        for (const t of namedTypes) {
          es.addEventListener(t, (ev) => {
            if (cancelled) return;
            const me = ev as MessageEvent<string>;
            if (typeof me.data === "string") handleSsePayload(me.data);
          });
        }
        es.onerror = () => {
          if (!cancelled) setConnected(false);
        };
      } catch {
        if (!cancelled) setConnected(false);
      }
    };

    const init = async () => {
      if (isDemoGhostsEnabled()) {
        await Promise.resolve();
        if (cancelled) return;
        setIsDemo(true);
        setProposals(getMockProjectProposals(projectId));
        setConnected(true);
        setLoading(false);
        return;
      }

      try {
        const res = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/proposals`,
          { cache: "no-store" },
        );
        if (cancelled) return;
        setIsDemo(false);
        if (res.status === 404) {
          // 后端未合入时静默空态，不抛错也不建无效 SSE
          setProposals([]);
          setConnected(false);
          setLoading(false);
          return;
        }
        if (res.ok) {
          const json = (await res.json()) as { proposals?: ProposalView[] };
          if (!cancelled) {
            setProposals(Array.isArray(json.proposals) ? json.proposals : []);
          }
          connectSse();
        }
      } catch {
        if (!cancelled) {
          setProposals([]);
          setConnected(false);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void init();

    return () => {
      cancelled = true;
      if (es) {
        es.close();
        es = null;
      }
    };
  }, [projectId]);

  const decide = useCallback(
    async (
      proposalId: string,
      action: ProposalDecideAction,
      channel: ProposalDecideChannel = "board_ghost",
    ): Promise<DecideResult> => {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.add(proposalId);
        return next;
      });

      const releaseBusy = () => {
        setBusyIds((prev) => {
          const next = new Set(prev);
          next.delete(proposalId);
          return next;
        });
      };

      // 演示模式：本地无网络完成状态流转 + 30s 回滚体验
      if (isDemo) {
        const target = proposalsRef.current.find((p) => p.id === proposalId);
        if (!target) {
          releaseBusy();
          return { ok: false, error: "提案不存在" };
        }
        const nextStatus =
          action === "commit"
            ? "committed"
            : action === "reject"
              ? "rejected"
              : "rolled_back";
        const updated: ProposalView = {
          ...target,
          status: action === "rollback" ? "pending" : nextStatus,
          decidedChannel: action === "rollback" ? null : channel,
          decidedAt: action === "rollback" ? null : new Date().toISOString(),
        };
        setProposals((prev) => upsertProposal(prev, updated));

        if (action === "commit") {
          setRollbackState({
            proposalId,
            title: target.title,
            remainingSec: 30,
            expiresAt: Date.now() + ROLLBACK_WINDOW_MS,
          });
        } else if (action === "rollback") {
          setRollbackState((prev) => (prev?.proposalId === proposalId ? null : prev));
        }

        releaseBusy();
        return { ok: true, data: { proposal: updated, committed: target.operations.length } };
      }

      try {
        const res = await fetch(
          `/api/proposals/${encodeURIComponent(proposalId)}/decide`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action, channel }),
          },
        );
        const payload = (await res.json().catch(() => ({}))) as Partial<DecideProposalResponse> & {
          error?: string;
        };
        if (!res.ok) {
          return { ok: false, error: payload.error || `操作失败（HTTP ${res.status}）` };
        }
        if (payload.proposal) {
          setProposals((prev) => upsertProposal(prev, payload.proposal!));
        }
        if (action === "commit") {
          const title =
            payload.proposal?.title ??
            proposalsRef.current.find((p) => p.id === proposalId)?.title ??
            "已采纳提案";
          setRollbackState({
            proposalId,
            title,
            remainingSec: 30,
            expiresAt: Date.now() + ROLLBACK_WINDOW_MS,
          });
        } else if (action === "rollback") {
          setRollbackState((prev) => (prev?.proposalId === proposalId ? null : prev));
        }
        router.refresh();
        return { ok: true, data: payload as DecideProposalResponse };
      } catch {
        return { ok: false, error: "网络异常，请稍后再试" };
      } finally {
        releaseBusy();
      }
    },
    [isDemo, router],
  );

  const dismissRollback = useCallback(() => {
    setRollbackState(null);
  }, []);

  const pendingProposals = proposals.filter((p) => p.status === "pending");

  return {
    proposals,
    pendingProposals,
    loading,
    connected,
    isDemo,
    busyIds,
    rollbackState,
    decide,
    dismissRollback,
  };
}
