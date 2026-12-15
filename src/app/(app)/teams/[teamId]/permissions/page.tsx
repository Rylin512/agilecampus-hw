import Link from "next/link";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { teams } from "@/db/schema";
import { getTeamMembership } from "@/lib/team";
import { listMembersWithPermissions } from "@/lib/team-permissions";
import { PermissionTable } from "./permission-table";

export default async function PermissionsPage({
  params,
}: {
  params: Promise<{ teamId: string }>;
}) {
  const { teamId } = await params;
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (!z.uuid().safeParse(teamId).success) notFound();

  // 团队成员可见（非管理员只读）；非成员 404，不泄露团队存在性
  const me = await getTeamMembership(session.user.id, teamId);
  if (!me) notFound();

  const [team] = await db.select().from(teams).where(eq(teams.id, teamId));
  if (!team) notFound();

  const members = await listMembersWithPermissions(teamId);

  return (
    <main className="mx-auto max-w-3xl space-y-6 py-5 sm:py-8">
      <header className="space-y-1">
        <Link href="/teams" className="back-link">
          ← 我的团队
        </Link>
        <h1 className="font-display text-2xl font-semibold text-ink">{team.name} · 权限管理</h1>
        <p className="text-sm text-ink-soft">
          四项团队权限按人勾选：前三项审核权限控制工作台与消息页的审批处理，「项目看板置顶」控制项目页任务置顶。
          管理员始终拥有全部权限，无须勾选。
        </p>
      </header>
      <PermissionTable
        teamId={teamId}
        members={members}
        isAdmin={me.role === "admin"}
        selfId={session.user.id}
      />
    </main>
  );
}
