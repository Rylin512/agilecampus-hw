import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { tasks as tasksTable, userTaskPins } from "@/db/schema";
import { createUser } from "@/lib/user";
import { createTeam, joinTeam, updateMemberRole } from "@/lib/team";
import { createProject } from "@/lib/project";
import {
  createTask,
  listMyTasks,
  listProjectTasks,
  togglePersonalTaskPin,
  toggleProjectTaskPin,
} from "@/lib/task";
import { setMemberPermission } from "@/lib/team-permissions";
import { ForbiddenError } from "@/lib/errors";
import { togglePersonalTaskPinAction } from "@/app/(app)/dashboard/actions";
import { toggleProjectTaskPinAction } from "@/app/(app)/projects/[projectId]/actions";
import { resetDb } from "./helpers";

const authMock = vi.hoisted(() => ({ userId: null as string | null }));
const revalidateMock = vi.hoisted(() => ({ fn: (...a: unknown[]) => { void a; } }));
vi.mock("@/lib/auth", () => ({
  auth: async () => (authMock.userId ? { user: { id: authMock.userId } } : null),
}));
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidateMock.fn(...a) }));

async function makeUser(email: string) {
  return createUser({ email, password: "password123", name: email.split("@")[0] });
}

async function scene() {
  const admin = await makeUser("admin@example.com");
  const team = await createTeam(admin.id, "置顶测试团");
  const student = await makeUser("student@example.com");
  await joinTeam(student.id, team.inviteCode);
  const teacher = await makeUser("teacher@example.com");
  await joinTeam(teacher.id, team.inviteCode);
  await updateMemberRole(admin.id, team.id, teacher.id, "teacher");
  const outsider = await makeUser("outsider@example.com");
  const project = await createProject(admin.id, team.id, { name: "项目A" });
  const task1 = await createTask(admin.id, project.id, {
    title: "任务一",
    assigneeId: student.id,
  });
  const task2 = await createTask(admin.id, project.id, {
    title: "任务二",
    assigneeId: admin.id,
  });
  return { admin, student, teacher, outsider, team, project, task1, task2 };
}

describe("双作用域任务置顶（工作台个人置顶 + 项目页团队置顶）", () => {
  beforeEach(async () => {
    await resetDb();
    authMock.userId = null;
    revalidateMock.fn = () => {};
  });

  it("工作台个人置顶仅写入 user_task_pins，仅自己可见，绝不影响 tasks.pinnedAt", async () => {
    const { admin, student, project, task1 } = await scene();

    const pinned = await togglePersonalTaskPin(student.id, task1.id);
    expect(pinned.pinned).toBe(true);
    expect(pinned.pinnedAt).toBeInstanceOf(Date);

    // 个人工作台可见 personalPinnedAt
    const myTasks = await listMyTasks(student.id);
    expect(myTasks.find((t) => t.id === task1.id)?.personalPinnedAt).toBeInstanceOf(Date);

    // 项目页 tasks.pinnedAt 不受任何影响
    const projTasks = await listProjectTasks(admin.id, project.id);
    expect(projTasks.find((t) => t.id === task1.id)?.pinnedAt).toBeNull();

    // 再次点击取消个人置顶
    const unpinned = await togglePersonalTaskPin(student.id, task1.id);
    expect(unpinned).toEqual({ pinned: false, pinnedAt: null });
    const myTasksAfter = await listMyTasks(student.id);
    expect(myTasksAfter.find((t) => t.id === task1.id)?.personalPinnedAt).toBeNull();
  });

  it("非成员调用个人置顶被拒（403）", async () => {
    const { outsider, task1 } = await scene();
    await expect(togglePersonalTaskPin(outsider.id, task1.id)).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    authMock.userId = outsider.id;
    const res = await togglePersonalTaskPinAction({ taskId: task1.id });
    expect("error" in res && res.status).toBe(403);
  });

  it("项目页置顶严格校验权限：无权限者 403，管理员与已勾选成员可操作，且不影响个人置顶", async () => {
    const { admin, student, teacher, team, project, task1 } = await scene();

    // 先让学生个人置顶 task1
    await togglePersonalTaskPin(student.id, task1.id);

    // 未授权学生与老师均被拒
    await expect(toggleProjectTaskPin(student.id, task1.id, project.id)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(toggleProjectTaskPin(teacher.id, task1.id, project.id)).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    authMock.userId = student.id;
    const denied = await toggleProjectTaskPinAction({ taskId: task1.id, projectId: project.id });
    expect("error" in denied && denied.status).toBe(403);

    // 管理员可直接置顶项目任务
    authMock.userId = admin.id;
    const adminPin = await toggleProjectTaskPinAction({ taskId: task1.id, projectId: project.id });
    expect("ok" in adminPin && adminPin.pinned).toBe(true);

    // 项目页对所有成员可见 pinnedAt
    const projForStudent = await listProjectTasks(student.id, project.id);
    expect(projForStudent.find((t) => t.id === task1.id)?.pinnedAt).toBeInstanceOf(Date);

    // 授予学生 pin_task 权限后，学生可取消项目置顶
    await setMemberPermission(admin.id, team.id, student.id, "pin_task", true);
    authMock.userId = student.id;
    const studentUnpin = await toggleProjectTaskPinAction({
      taskId: task1.id,
      projectId: project.id,
    });
    expect("ok" in studentUnpin && studentUnpin.pinned).toBe(false);

    // 取消项目置顶后，学生本人的个人置顶依然完好无损
    const personalRows = await db
      .select()
      .from(userTaskPins)
      .where(eq(userTaskPins.userId, student.id));
    expect(personalRows).toHaveLength(1);
    expect(personalRows[0].taskId).toBe(task1.id);

    const [taskRow] = await db
      .select({ pinnedAt: tasksTable.pinnedAt })
      .from(tasksTable)
      .where(eq(tasksTable.id, task1.id));
    expect(taskRow.pinnedAt).toBeNull();
  });
});
