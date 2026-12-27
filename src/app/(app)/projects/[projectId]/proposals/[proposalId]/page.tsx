import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { tasks as tasksTable } from "@/db/schema";
import { getProjectForUser, listProjectMilestones } from "@/lib/project";
import { getProposalForUser } from "@/lib/proposals/service";
import { getTaskDetail, listProjectDependencies, listSubtasks } from "@/lib/task";
import { listTeamMembers } from "@/lib/team";
import { listAttachments } from "@/lib/attachment";
import { listTaskComments } from "@/lib/comment";
import { resolveUserTimeZone } from "@/lib/time-pref";
import { ProposalDetailEditor } from "./proposal-detail-editor";

export default async function ProposalDetailPage({
  params,
}: {
  params: Promise<{ projectId: string; proposalId: string }>;
}) {
  const { projectId, proposalId } = await params;
  const session = await auth();
  if (!session?.user) redirect("/login");

  const idsOk =
    z.uuid().safeParse(projectId).success && z.uuid().safeParse(proposalId).success;
  if (!idsOk) notFound();

  const access = await getProjectForUser(session.user.id, projectId);
  if (!access) notFound();
  const canWrite = access.role === "admin" || access.role === "student";
  const tz = await resolveUserTimeZone(session.user.id);

  const proposal = await getProposalForUser(session.user.id, proposalId).catch(() => null);
  if (!proposal || proposal.projectId !== projectId) notFound();

  const [members, milestones, allProjectTasks, projectDeps] = await Promise.all([
    listTeamMembers(access.project.teamId),
    listProjectMilestones(session.user.id, projectId),
    db
      .select({
        id: tasksTable.id,
        title: tasksTable.title,
        parentTaskId: tasksTable.parentTaskId,
      })
      .from(tasksTable)
      .where(eq(tasksTable.projectId, projectId))
      .orderBy(tasksTable.sortOrder),
    listProjectDependencies(session.user.id, projectId),
  ]);

  // 定位提案对应的原真实任务（若为 update_task 或 create_subtask 挂载到已有任务）
  const updateOp = proposal.operations.find((op) => op.kind === "update_task");
  const firstSubtaskOp = proposal.operations.find((op) => op.kind === "create_subtask");
  const baseTaskId =
    updateOp?.kind === "update_task"
      ? updateOp.taskId
      : proposal.triggerTaskId ??
        (firstSubtaskOp?.kind === "create_subtask" &&
        z.uuid().safeParse(firstSubtaskOp.parentTaskId).success
          ? firstSubtaskOp.parentTaskId
          : null);

  let baseTask: {
    id: string;
    parentTaskId: string | null;
    title: string;
    description: string | null;
    status: "todo" | "doing" | "done";
    priority: "low" | "medium" | "high";
    assigneeId: string | null;
    assigneeName: string | null;
    milestoneId: string | null;
    startDate: string | null;
    dueDate: string | null;
    createdAt: string;
    updatedAt: string;
  } | null = null;
  let existingSubtasks: Array<{
    id: string;
    title: string;
    status: string;
    priority: string;
    assigneeName: string | null;
    dueDate: string | null;
  }> = [];
  let existingAttachments: Array<{
    id: string;
    filename: string;
    size: number;
    uploaderName: string;
    createdAt: string;
  }> = [];
  let existingComments: Array<{
    id: string;
    content: string;
    authorName: string;
    createdAt: string;
  }> = [];

  if (baseTaskId) {
    const task = await getTaskDetail(session.user.id, baseTaskId).catch(() => null);
    if (task && task.projectId === projectId) {
      baseTask = {
        id: task.id,
        parentTaskId: task.parentTaskId,
        title: task.title,
        description: task.description,
        status: task.status,
        priority: task.priority,
        assigneeId: task.assigneeId,
        assigneeName: task.assigneeName,
        milestoneId: task.milestoneId,
        startDate: task.startDate,
        dueDate: task.dueDate,
        createdAt: task.createdAt.toISOString(),
        updatedAt: task.updatedAt.toISOString(),
      };
      const [subs, atts, comms] = await Promise.all([
        listSubtasks(session.user.id, task.id),
        listAttachments(session.user.id, task.id),
        listTaskComments(session.user.id, task.id),
      ]);
      existingSubtasks = subs.map((s) => ({
        id: s.id,
        title: s.title,
        status: s.status,
        priority: s.priority,
        assigneeName: s.assigneeName,
        dueDate: s.dueDate,
      }));
      existingAttachments = atts.map((a) => ({
        id: a.id,
        filename: a.filename,
        size: a.size,
        uploaderName: a.uploaderName ?? "未知用户",
        createdAt: a.createdAt.toISOString(),
      }));
      existingComments = comms.map((c) => ({
        id: c.id,
        content: c.content,
        authorName: c.authorName,
        createdAt: c.createdAt.toISOString(),
      }));
    }
  }

  const siblingTasks = baseTask
    ? allProjectTasks.filter(
        (t) => t.id !== baseTask.id && t.parentTaskId === baseTask.parentTaskId,
      )
    : allProjectTasks.filter((t) => t.parentTaskId === null);
  const siblingIdSet = new Set(siblingTasks.map((t) => t.id));
  const basePredecessorIds = baseTask
    ? projectDeps
        .filter((d) => d.successorId === baseTask.id && siblingIdSet.has(d.predecessorId))
        .map((d) => d.predecessorId)
    : [];
  const baseSuccessorIds = baseTask
    ? projectDeps
        .filter((d) => d.predecessorId === baseTask.id && siblingIdSet.has(d.successorId))
        .map((d) => d.successorId)
    : [];

  return (
    <main className="mx-auto max-w-5xl space-y-6 py-5 sm:py-8">
      <div>
        <Link href={`/projects/${projectId}`} className="back-link">
          ← 返回项目
        </Link>
      </div>

      <ProposalDetailEditor
        projectId={projectId}
        timeZone={tz}
        canWrite={canWrite}
        initialProposal={proposal}
        baseTask={baseTask}
        members={members.map((m) => ({ id: m.id, name: m.name }))}
        milestones={milestones.map((m) => ({ id: m.id, title: m.title }))}
        siblingTasks={siblingTasks.map((t) => ({ id: t.id, title: t.title }))}
        basePredecessorIds={basePredecessorIds}
        baseSuccessorIds={baseSuccessorIds}
        existingSubtasks={existingSubtasks}
        existingAttachments={existingAttachments}
        existingComments={existingComments}
      />
    </main>
  );
}
