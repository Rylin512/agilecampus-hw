import Link from "next/link";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { teams } from "@/db/schema";
import { getTeamMembership } from "@/lib/team";
import { hasPermission } from "@/lib/team-permissions";
import { listTeamResourceUsages } from "@/lib/resource";
import { listMyResourceRequests } from "@/lib/approval";
import { formatShortDateTime } from "@/lib/time";
import { resolveUserTimeZone } from "@/lib/time-pref";
import { ResourceForm } from "./resource-form";
import { ResourceUsageList } from "./resource-usage-list";
import "./resources.css";

function fmtDuration(min: number): string {
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`;
}

export default async function ResourcesPage({
  params,
}: {
  params: Promise<{ teamId: string }>;
}) {
  const { teamId } = await params;
  const session = await auth();
  if (!session?.user) redirect("/login");

  if (!z.uuid().safeParse(teamId).success) notFound();
  const me = await getTeamMembership(session.user.id, teamId);
  if (!me) notFound();

  const [team] = await db.select().from(teams).where(eq(teams.id, teamId));
  if (!team) notFound();

  const tz = await resolveUserTimeZone(session.user.id);
  const { usages, byUser, byResource } = await listTeamResourceUsages(session.user.id, teamId);
  // 我的占用申请（无审核权成员提交待审批的那份），与任务完成审批同款的状态可见性
  const myRequests = await listMyResourceRequests(session.user.id, teamId);
  const active = usages.filter((u) => u.active);
  // 有资源审核权（admin 或被勾选者）登记直接生效；其余成员登记转审批
  const needsApproval = !hasPermission(me.role, me, "resource");
  const serializedUsages = usages.map((u) => ({
    id: u.id,
    resourceName: u.resourceName,
    purpose: u.purpose,
    userId: u.userId,
    userName: u.userName,
    startTime: u.startTime.toISOString(),
    endTime: u.endTime ? u.endTime.toISOString() : null,
    active: u.active,
    durationMinutes: u.durationMinutes,
  }));

  return (
    <main className="mx-auto max-w-3xl space-y-8 py-5 sm:py-8" data-tutorial="team-resources-page">
      <header className="space-y-1">
        <Link href="/teams" className="back-link">
          ← 我的团队
        </Link>
        <h1 className="font-display text-2xl font-semibold text-ink">{team.name} · 资源占用</h1>
        <p className="text-sm text-ink-soft">
          登记谁在何时占用了哪项共享资源。当前{" "}
          <span className="ru-count font-medium">{active.length}</span> 项占用中。
        </p>
      </header>

      <ResourceForm teamId={teamId} timeZone={tz} needsApproval={needsApproval} />

      {myRequests.length > 0 && (
        <section className="ac-card p-5">
          <h2 className="font-display text-base font-semibold text-ink">我的申请</h2>
          <ul className="mt-3 space-y-2.5">
            {myRequests.map((r) => (
              <li key={r.id} className="flex items-baseline justify-between gap-2 text-sm">
                <span className="min-w-0">
                  <span className="block truncate font-medium text-ink">{r.resourceName}</span>
                  <span className="block truncate text-xs text-ink-faint">
                    {formatShortDateTime(tz, r.createdAt)} 提交
                    {r.decidedAt && r.approverName
                      ? ` · ${r.approverName} 于 ${formatShortDateTime(tz, r.decidedAt)} 决定`
                      : " · 等待老师或管理员审批"}
                  </span>
                </span>
                {r.status === "pending" && (
                  <span className="ac-badge shrink-0 bg-medium-soft text-medium">审批中</span>
                )}
                {r.status === "approved" && (
                  <span className="ac-badge shrink-0 bg-done/10 text-done">已通过</span>
                )}
                {r.status === "rejected" && (
                  <span className="ac-badge shrink-0 bg-high-soft text-high">已驳回</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* 时长汇总 */}
      <div className="grid gap-4 sm:grid-cols-2">
        <StatCard title="按成员用时" rows={byUser.map((r) => ({ label: r.userName, minutes: r.totalMinutes }))} />
        <StatCard title="按资源用时" rows={byResource.map((r) => ({ label: r.resourceName, minutes: r.totalMinutes }))} />
      </div>

      {/* 占用记录（含常驻筛选 + 占用中 / 已结束双分区） */}
      <ResourceUsageList
        teamId={teamId}
        timeZone={tz}
        currentUserId={session.user.id}
        isAdmin={me.role === "admin"}
        usages={serializedUsages}
      />
    </main>
  );
}

function StatCard({
  title,
  rows,
}: {
  title: string;
  rows: { label: string; minutes: number }[];
}) {
  return (
    <div className="ac-card p-4">
      <h3 className="mb-2 text-sm font-semibold text-ink">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-xs text-ink-faint">尚无已结束的占用</p>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((r) => (
            <li key={r.label} className="flex items-center justify-between text-sm">
              <span className="truncate text-ink-soft">{r.label}</span>
              <span className="ml-2 shrink-0 font-medium tabular-nums text-ink">
                {fmtDuration(r.minutes)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
