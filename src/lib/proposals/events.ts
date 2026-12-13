import type { ProjectSseEvent } from "./types";

/**
 * 项目级提案事件总线（进程内 SSE 房间）。
 *
 * 与 documents/events.ts 同一套 globalThis 单例思路：dev HMR 换模块时不能丢
 * 已经建立的连接；多实例部署下事件不跨进程，但提案状态仍由数据库条件更新兜底。
 */

export type ProposalSubscriber = {
  id: string;
  userId: string;
  send: (event: ProjectSseEvent) => void;
  close: () => void;
};

type Bus = Map<string, Set<ProposalSubscriber>>;

const GLOBAL_KEY = Symbol.for("agilecampus.proposalEventBus");
const globalForBus = globalThis as unknown as { [GLOBAL_KEY]?: Bus };

function bus(): Bus {
  return (globalForBus[GLOBAL_KEY] ??= new Map());
}

export function subscribeProject(
  projectId: string,
  subscriber: ProposalSubscriber,
): () => void {
  const rooms = bus();
  let room = rooms.get(projectId);
  if (!room) {
    room = new Set();
    rooms.set(projectId, room);
  }
  room.add(subscriber);
  return () => {
    const current = rooms.get(projectId);
    if (!current) return;
    current.delete(subscriber);
    if (current.size === 0) rooms.delete(projectId);
  };
}

export function broadcastProject(projectId: string, event: ProjectSseEvent): void {
  const room = bus().get(projectId);
  if (!room) return;
  for (const subscriber of [...room]) {
    try {
      subscriber.send(event);
    } catch {
      // 连接已断；由 SSE route 的 abort 清理负责退订
    }
  }
}

export function __resetProposalBusForTests(): void {
  bus().clear();
}
