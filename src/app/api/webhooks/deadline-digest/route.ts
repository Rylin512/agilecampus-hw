import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { projects, teamMembers } from "@/db/schema";
import {
  authenticateBearerWithPolicy,
  mapAgentError,
  unauthorized,
} from "@/lib/agent-auth";
import { ForbiddenError } from "@/lib/errors";
import { getProjectForUser } from "@/lib/project";
import {
  dispatchEventToUserSubscriptions,
  dispatchOutboundEvent,
  type DeadlineDigestPayload,
  type DeadlineDigestTask,
} from "@/lib/proposals/outbound-webhook";
import {
  deliverToSubscriptionRow,
  listAllEnabledSubscriptionsByEvent,
} from "@/lib/proposals/webhook-subscriptions";
import { listMyTasks, listProjectTasks } from "@/lib/task";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const digestBodySchema = z
  .object({
    projectId: z.string().uuid().optional(),
    userId: z.string().uuid().optional(),
  })
  .default({});

function safeSecretEqual(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

async function resolveCronActorId(
  explicitUserId: string | undefined,
  projectId: string | undefined,
): Promise<string | null> {
  if (explicitUserId) return explicitUserId;
  const envUserId = process.env.EXTERNAL_AGENT_CRON_USER_ID?.trim();
  if (envUserId) return envUserId;
  if (!projectId) return null;

  const [member] = await db
    .select({ userId: teamMembers.userId })
    .from(projects)
    .innerJoin(teamMembers, eq(projects.teamId, teamMembers.teamId))
    .where(eq(projects.id, projectId))
    .limit(1);
  return member?.userId ?? null;
}

async function buildDigestForUser(
  actorId: string,
  now: Date,
  projectId?: string,
): Promise<DeadlineDigestPayload> {
  const today = formatLocalDate(now);
  const tomorrow = formatLocalDate(new Date(now.getTime() + 24 * 60 * 60 * 1000));

  let candidates: DeadlineDigestTask[];
  if (projectId) {
    const access = await getProjectForUser(actorId, projectId);
    if (!access) throw new ForbiddenError();
    const projectTasks = await listProjectTasks(actorId, projectId);
    candidates = projectTasks
      .filter((task) => task.status !== "done" && Boolean(task.dueDate))
      .map((task) => ({
        id: task.id,
        title: task.title,
        status: task.status,
        priority: task.priority,
        dueDate: task.dueDate,
        projectId: access.project.id,
        projectName: access.project.name,
        assigneeName: task.assigneeName,
      }));
  } else {
    const myTasks = await listMyTasks(actorId);
    candidates = myTasks
      .filter((task) => task.status !== "done" && Boolean(task.dueDate))
      .map((task) => ({
        id: task.id,
        title: task.title,
        status: task.status,
        priority: task.priority,
        dueDate: task.dueDate,
        projectId: task.projectId,
        projectName: task.projectName,
      }));
  }

  const overdue = candidates.filter((task) => task.dueDate! < today);
  const dueToday = candidates.filter((task) => task.dueDate === today);
  const dueWithin24h = candidates.filter((task) => task.dueDate === tomorrow);

  const summary = {
    overdueCount: overdue.length,
    dueTodayCount: dueToday.length,
    dueWithin24hCount: dueWithin24h.length,
    totalCount: overdue.length + dueToday.length + dueWithin24h.length,
  };

  const timestamp = now.toISOString();
  return {
    event: "tasks.deadline_digest",
    timestamp,
    generatedAt: timestamp,
    today,
    projectId: projectId ?? null,
    summary,
    overdue,
    dueToday,
    dueWithin24h,
  };
}

/**
 * POST /api/webhooks/deadline-digest
 *
 * 「今日待办 / 临期任务」推送接口（严格用户隔离）：
 * - Bearer PAT 调用：仅查当前 PAT 所属用户自己的逾期/今日/24h 内临期任务，优先推至该用户自己的订阅渠道（无订阅时回退环境变量）；
 * - Cron Secret（X-AgileCampus-Cron-Secret）定时调用：未指定 userId/projectId 时遍历所有订阅了 tasks.deadline_digest 的用户，
 *   按每个 userId 独立查询并仅推送至其本人渠道（无临期任务的用户跳过不打扰）。
 */
export async function POST(req: Request) {
  const cronSecretEnv = process.env.EXTERNAL_AGENT_WEBHOOK_SECRET?.trim() ?? "";
  const cronSecretHeader = req.headers.get("x-agilecampus-cron-secret")?.trim() ?? "";
  const isCronAuth = Boolean(
    cronSecretEnv && cronSecretHeader && safeSecretEqual(cronSecretHeader, cronSecretEnv),
  );

  let bearerUserId: string | null = null;
  if (!isCronAuth) {
    const policy = await authenticateBearerWithPolicy(req);
    if (!policy) return unauthorized();
    if (!policy.scopes.includes("read")) {
      return NextResponse.json(
        { error: "当前令牌缺少 read 权限域，无法拉取临期任务摘要" },
        { status: 403 },
      );
    }
    bearerUserId = policy.userId;
  }

  let parsedBody: z.infer<typeof digestBodySchema>;
  const rawText = (await req.text()).trim();
  if (!rawText) {
    parsedBody = {};
  } else {
    let jsonBody: unknown;
    try {
      jsonBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json({ error: "请求体不是合法的 JSON" }, { status: 400 });
    }
    const result = digestBodySchema.safeParse(jsonBody);
    if (!result.success) {
      return NextResponse.json(
        { error: "请求格式无效", issues: result.error.issues },
        { status: 400 },
      );
    }
    parsedBody = result.data;
  }

  const now = new Date();
  const today = formatLocalDate(now);

  try {
    // 1. 服务器 Cron 多用户独立推送模式（未显式指定 userId / projectId 时）
    if (isCronAuth && !parsedBody.userId && !parsedBody.projectId) {
      const allSubs = await listAllEnabledSubscriptionsByEvent("tasks.deadline_digest");
      if (allSubs.length > 0) {
        const subsByUser = new Map<string, typeof allSubs>();
        for (const sub of allSubs) {
          const list = subsByUser.get(sub.userId) ?? [];
          list.push(sub);
          subsByUser.set(sub.userId, list);
        }

        let usersNotified = 0;
        let usersSkipped = 0;
        const userResults: Array<{
          userId: string;
          skipped: boolean;
          summary: DeadlineDigestPayload["summary"];
          deliveries: Awaited<ReturnType<typeof deliverToSubscriptionRow>>[];
        }> = [];

        for (const [userId, userSubs] of subsByUser.entries()) {
          const payload = await buildDigestForUser(userId, now);
          if (payload.summary.totalCount === 0) {
            usersSkipped += 1;
            userResults.push({
              userId,
              skipped: true,
              summary: payload.summary,
              deliveries: [],
            });
            continue;
          }

          const deliveries = await Promise.all(
            userSubs.map((sub) => deliverToSubscriptionRow(sub, payload)),
          );
          usersNotified += 1;
          userResults.push({
            userId,
            skipped: false,
            summary: payload.summary,
            deliveries,
          });
        }

        return NextResponse.json({
          ok: true,
          mode: "cron_multi_user",
          event: "tasks.deadline_digest",
          today,
          usersScanned: subsByUser.size,
          usersNotified,
          usersSkipped,
          results: userResults,
        });
      }
    }

    // 2. 单用户模式（Bearer PAT，或 Cron 指定了 userId / projectId / EXTERNAL_AGENT_CRON_USER_ID）
    const actorId =
      bearerUserId ??
      (await resolveCronActorId(parsedBody.userId, parsedBody.projectId));

    if (!actorId) {
      return NextResponse.json(
        {
          ok: true,
          mode: "cron_multi_user",
          event: "tasks.deadline_digest",
          today,
          usersScanned: 0,
          usersNotified: 0,
          usersSkipped: 0,
          results: [],
        },
      );
    }

    const payload = await buildDigestForUser(actorId, now, parsedBody.projectId);

    // 优先推送至该用户自己的数据库订阅；若该用户尚未配置任何订阅，再回退环境变量渠道
    const userDeliveries = await dispatchEventToUserSubscriptions(
      actorId,
      "tasks.deadline_digest",
      payload,
    );
    const deliveries =
      userDeliveries.length > 0
        ? userDeliveries
        : await dispatchOutboundEvent(payload);

    return NextResponse.json({
      ok: true,
      mode: userDeliveries.length > 0 ? "user_subscriptions" : "env_fallback",
      event: payload.event,
      today: payload.today,
      projectId: payload.projectId,
      summary: payload.summary,
      deliveries,
    });
  } catch (error) {
    return mapAgentError(error, "[POST /api/webhooks/deadline-digest]");
  }
}
