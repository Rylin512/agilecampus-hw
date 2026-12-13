import { randomUUID } from "node:crypto";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { getProjectForUser } from "@/lib/project";
import {
  subscribeProject,
  type ProposalSubscriber,
} from "@/lib/proposals/events";
import type { ProjectSseEvent } from "@/lib/proposals/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ projectId: string }> };

/** GET /api/projects/[projectId]/events —— 项目提案 SSE（created / updated / decided）。 */
export async function GET(req: Request, ctx: Ctx) {
  const session = await auth();
  if (!session?.user) return new Response("未登录", { status: 401 });

  const { projectId } = await ctx.params;
  if (!z.uuid().safeParse(projectId).success) {
    return new Response("项目不存在", { status: 404 });
  }
  const access = await getProjectForUser(session.user.id, projectId);
  if (!access) return new Response("项目不存在", { status: 404 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let accessCheck: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => void) | null = null;

      const close = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        if (accessCheck) clearInterval(accessCheck);
        unsubscribe?.();
        req.signal.removeEventListener("abort", cleanup);
        try {
          controller.close();
        } catch {
          // 已关闭
        }
      };

      const send = (event: ProjectSseEvent) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
          );
        } catch {
          cleanup();
        }
      };

      const cleanup = () => {
        if (!closed) close();
      };

      const subscriber: ProposalSubscriber = {
        id: randomUUID(),
        userId: session.user.id,
        send,
        close: cleanup,
      };
      unsubscribe = subscribeProject(projectId, subscriber);

      send({ type: "ping", ts: Date.now() });
      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          cleanup();
        }
      }, 15_000);
      accessCheck = setInterval(async () => {
        if (closed) return;
        const latest = await getProjectForUser(session.user.id, projectId).catch(() => null);
        if (!latest) cleanup();
      }, 60_000);
      req.signal.addEventListener("abort", cleanup, { once: true });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
