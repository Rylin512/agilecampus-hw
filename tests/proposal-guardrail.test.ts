import { beforeEach, describe, expect, it } from "vitest";
import { createUser } from "@/lib/user";
import { createTeam } from "@/lib/team";
import { createProject } from "@/lib/project";
import {
  createTask,
  listProjectDependencies,
  setTaskPredecessors,
  setTaskSuccessors,
} from "@/lib/task";
import { runGuardrail } from "@/lib/proposals/guardrail";
import { decideProposal, submitProposal, updateProposalDraft } from "@/lib/proposals/service";
import { db } from "@/db";
import { aiProposals, skills, tasks } from "@/db/schema";
import { eq } from "drizzle-orm";
import { DRAFT_PARENT_TASK_ID, type ProposalOperation } from "@/lib/proposals/types";
import { resetDb } from "./helpers";

beforeEach(async () => {
  await resetDb();
  await db.delete(aiProposals);
});

async function scene() {
  const owner = await createUser({
    email: "guard-owner@example.com",
    password: "password123",
    name: "守护测试",
  });
  const team = await createTeam(owner.id, "守护测试组");
  const project = await createProject(owner.id, team.id, {
    name: "守卫项目",
    startDate: "2026-12-01",
    endDate: "2026-12-31",
  });
  return { owner, team, project };
}

function check(report: Awaited<ReturnType<typeof runGuardrail>>, key: string) {
  return report.checks.find((item) => item.key === key)!;
}

describe("proposal guardrail", () => {
  it("输出 6 维报告，干净的建任务提案全部通过", async () => {
    const { owner, project } = await scene();
    const operations: ProposalOperation[] = [
      { kind: "create_task", title: "补齐实验记录", dueDate: "2026-12-20" },
    ];
    const report = await runGuardrail({ actorId: owner.id, projectId: project.id, operations });
    expect(report.checks).toHaveLength(6);
    expect(report.passed).toBe(true);
    expect(report.scoreText).toContain("6/6");
    expect(check(report, "entity").status).toBe("pass");
    expect(check(report, "permission").status).toBe("pass");
  });

  it("实体不存在 -> entity fail，整体 passed=false", async () => {
    const { owner, project } = await scene();
    const report = await runGuardrail({
      actorId: owner.id,
      projectId: project.id,
      operations: [
        {
          kind: "update_task",
          taskId: "00000000-0000-4000-8000-000000000999",
          taskTitle: "幽灵任务",
          patch: { title: "改名" },
        },
      ],
    });
    expect(check(report, "entity").status).toBe("fail");
    expect(report.passed).toBe(false);
  });

  it("日期倒挂 -> dates fail", async () => {
    const { owner, project } = await scene();
    const report = await runGuardrail({
      actorId: owner.id,
      projectId: project.id,
      operations: [
        {
          kind: "create_task",
          title: "倒挂任务",
          startDate: "2026-12-20",
          dueDate: "2026-12-10",
        },
      ],
    });
    expect(check(report, "dates").status).toBe("fail");
  });

  it("乐观锁基线漂移 -> version fail", async () => {
    const { owner, project } = await scene();
    const task = await createTask(owner.id, project.id, { title: "版本任务" });
    const report = await runGuardrail({
      actorId: owner.id,
      projectId: project.id,
      operations: [
        {
          kind: "update_task",
          taskId: task.id,
          taskTitle: task.title,
          expectedUpdatedAt: "2000-01-01T00:00:00.000Z",
          patch: { title: "被覆盖的标题" },
        },
      ],
    });
    expect(check(report, "version").status).toBe("fail");
  });

  it("依赖调整形成环 -> dag fail", async () => {
    const { owner, project } = await scene();
    const a = await createTask(owner.id, project.id, { title: "A" });
    const b = await createTask(owner.id, project.id, { title: "B" });
    await setTaskSuccessors(owner.id, a.id, [b.id]);
    const report = await runGuardrail({
      actorId: owner.id,
      projectId: project.id,
      operations: [
        {
          kind: "edit_links",
          predecessorId: b.id,
          predecessorTitle: "B",
          add: [a.id],
          remove: [],
        },
      ],
    });
    expect(check(report, "dag").status).toBe("fail");
  });

  it("非项目成员 -> permission fail", async () => {
    const { project } = await scene();
    const outsider = await createUser({
      email: "guard-outsider@example.com",
      password: "password123",
      name: "局外人",
    });
    const report = await runGuardrail({
      actorId: outsider.id,
      projectId: project.id,
      operations: [{ kind: "create_task", title: "越权任务" }],
    });
    expect(check(report, "permission").status).toBe("fail");
    expect(report.passed).toBe(false);
  });
});

describe("proposal service commit / rollback", () => {
  it("提交时自动跑护栏，commit 后回滚能恢复任务快照", async () => {
    const { owner, project } = await scene();
    const task = await createTask(owner.id, project.id, { title: "原始标题" });
    const proposal = await submitProposal({
      actorId: owner.id,
      projectId: project.id,
      source: "bot_watch",
      agentLabel: "守护测试",
      triggerEvent: "task.updated",
      title: "修改任务标题",
      operations: [
        {
          kind: "update_task",
          taskId: task.id,
          taskTitle: task.title,
          expectedUpdatedAt: task.updatedAt.toISOString(),
          patch: { title: "提案新标题" },
        },
      ],
    });
    expect(proposal.guardrailReport.passed).toBe(true);
    expect(proposal.status).toBe("pending");

    const committed = await decideProposal(owner.id, proposal.id, {
      action: "commit",
      channel: "board_ghost",
    });
    expect(committed.proposal.status).toBe("committed");
    expect(committed.proposal.beforeSnapshot?.tasks[0]?.title).toBe("原始标题");
    const [afterCommit] = await db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(afterCommit.title).toBe("提案新标题");

    const rolledBack = await decideProposal(owner.id, proposal.id, {
      action: "rollback",
      channel: "board_ghost",
    });
    expect(rolledBack.proposal.status).toBe("pending");
    expect(rolledBack.proposal.decidedAt).toBeNull();
    expect(rolledBack.proposal.beforeSnapshot).toBeNull();
    expect(rolledBack.proposal.guardrailReport.passed).toBe(true);
    const [afterRollback] = await db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(afterRollback.title).toBe("原始标题");

    // 复位后刷新了乐观锁基线，再次采纳应顺利落库而不误报冲突
    const recommitted = await decideProposal(owner.id, proposal.id, {
      action: "commit",
      channel: "board_ghost",
    });
    expect(recommitted.proposal.status).toBe("committed");
    const [afterRecommit] = await db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(afterRecommit.title).toBe("提案新标题");
  });
});

describe("P1 skill proposal", () => {
  it("create_skill_draft 可落库、回滚复位为 pending 并支持再次采纳", async () => {
    const { owner, project } = await scene();
    const proposal = await submitProposal({
      actorId: owner.id,
      projectId: project.id,
      source: "chat_ambient",
      agentLabel: "盘古群聊听诊 Bot",
      triggerEvent: "chat.consensus_detected",
      title: "沉淀接口联调规范",
      operations: [
        {
          kind: "create_skill_draft",
          name: "接口联调规范",
          description: "需要联调前后端接口时使用",
          instructions: "1. 先对齐字段；2. 写 Mock；3. 联调后补回归。",
        },
      ],
    });
    const committed = await decideProposal(owner.id, proposal.id, {
      action: "commit",
      channel: "group_chat",
    });
    expect(committed.proposal.status).toBe("committed");
    const created = await db.select().from(skills).where(eq(skills.userId, owner.id));
    expect(created.map((row) => row.name)).toContain("接口联调规范");

    const rolledBack = await decideProposal(owner.id, proposal.id, {
      action: "rollback",
      channel: "group_chat",
    });
    expect(rolledBack.proposal.status).toBe("pending");
    const remaining = await db.select().from(skills).where(eq(skills.userId, owner.id));
    expect(remaining).toHaveLength(0);

    // 再次采纳应重新落库
    const recommitted = await decideProposal(owner.id, proposal.id, {
      action: "commit",
      channel: "group_chat",
    });
    expect(recommitted.proposal.status).toBe("committed");
    const recreated = await db.select().from(skills).where(eq(skills.userId, owner.id));
    expect(recreated.map((row) => row.name)).toContain("接口联调规范");
  });
});

describe("幽灵提案人工编辑、6 维护栏复检与恢复 AI 默认方案", () => {
  it("编辑草案立即重跑 6 维护栏，支持一键恢复 AI 原始方案，且支持带草稿子任务的新建与回滚", async () => {
    const { owner, project } = await scene();
    const proposal = await submitProposal({
      actorId: owner.id,
      projectId: project.id,
      source: "mcp_external",
      agentLabel: "Claude Code via MCP",
      triggerEvent: "mcp.create_task",
      title: "AI 建议新建宣传海报任务",
      operations: [
        {
          kind: "create_task",
          title: "AI 原始任务标题",
          description: "AI 原始描述",
          priority: "medium",
          startDate: "2026-12-05",
          dueDate: "2026-12-10",
        },
      ],
    });
    expect(proposal.hasManualEdits).toBe(false);
    expect(proposal.guardrailReport.passed).toBe(true);

    // 1. 人工改成倒置日期：6 维护栏应拦截（dates fail）
    const invalidEdit = await updateProposalDraft(owner.id, proposal.id, {
      operations: [
        {
          kind: "create_task",
          title: "人工微调标题",
          description: "人工补充描述",
          priority: "high",
          startDate: "2026-12-20",
          dueDate: "2026-12-10",
        },
      ],
    });
    expect(invalidEdit.hasManualEdits).toBe(true);
    expect(invalidEdit.guardrailReport.passed).toBe(false);
    expect(check(invalidEdit.guardrailReport, "dates").status).toBe("fail");

    // 2. 一键恢复 AI 默认方案：应回到原始标题与通过态
    const restored = await updateProposalDraft(owner.id, proposal.id, {
      resetToOriginal: true,
    });
    expect(restored.hasManualEdits).toBe(false);
    expect(restored.guardrailReport.passed).toBe(true);
    expect(restored.operations[0]).toMatchObject({
      kind: "create_task",
      title: "AI 原始任务标题",
    });

    // 3. 人工合法微调 + 追加草稿子任务 → 6 维护栏通过 → 拍板落库同时建父子任务 → 回滚全部清除
    const editedWithSub = await updateProposalDraft(owner.id, proposal.id, {
      operations: [
        {
          kind: "create_task",
          title: "最终确认海报任务",
          description: "含子任务清单",
          priority: "high",
          startDate: "2026-12-05",
          dueDate: "2026-12-12",
        },
        {
          kind: "create_subtask",
          parentTaskId: DRAFT_PARENT_TASK_ID,
          title: "输出首版视觉稿",
          priority: "medium",
          dueDate: "2026-12-08",
        },
      ],
    });
    expect(editedWithSub.guardrailReport.passed).toBe(true);

    const committed = await decideProposal(owner.id, proposal.id, {
      action: "commit",
      channel: "board_ghost",
    });
    expect(committed.proposal.status).toBe("committed");
    const createdTasks = await db
      .select()
      .from(tasks)
      .where(eq(tasks.projectId, project.id));
    expect(createdTasks).toHaveLength(2);
    const parent = createdTasks.find((t) => t.parentTaskId === null)!;
    const child = createdTasks.find((t) => t.parentTaskId === parent.id)!;
    expect(parent.title).toBe("最终确认海报任务");
    expect(child.title).toBe("输出首版视觉稿");

    // 一键回滚：父子任务一并删除，提案复位为 pending
    const rolled = await decideProposal(owner.id, proposal.id, {
      action: "rollback",
      channel: "board_ghost",
    });
    expect(rolled.proposal.status).toBe("pending");
    const afterRollback = await db
      .select()
      .from(tasks)
      .where(eq(tasks.projectId, project.id));
    expect(afterRollback).toHaveLength(0);
  });

  it("支持前置/后置任务设置与成环拦截，幽灵新建任务草案依赖经 6 维护栏校验并可落库回滚", async () => {
    const { owner, project } = await scene();
    const taskA = await createTask(owner.id, project.id, { title: "前置任务 A" });
    const taskB = await createTask(owner.id, project.id, { title: "后置任务 B" });

    // 普通任务 setTaskPredecessors：A -> B 成功；再把 B 设为 A 的前置应报循环
    await setTaskPredecessors(owner.id, taskB.id, [taskA.id]);
    await expect(setTaskPredecessors(owner.id, taskA.id, [taskB.id])).rejects.toThrow("循环");

    // 幽灵新建任务草案：若把下游 B 设为前置、上游 A 设为后置（B -> draft -> A，与已有 A -> B 成环），6 维护栏拦截
    const proposal = await submitProposal({
      actorId: owner.id,
      projectId: project.id,
      source: "mcp_external",
      agentLabel: "Claude Code via MCP",
      triggerEvent: "mcp.create_task",
      title: "带依赖关系的新任务",
      operations: [
        { kind: "create_task", title: "中间任务 M", priority: "medium" },
        { kind: "edit_links", predecessorId: taskB.id, add: [DRAFT_PARENT_TASK_ID], remove: [] },
        { kind: "edit_links", predecessorId: DRAFT_PARENT_TASK_ID, add: [taskA.id], remove: [] },
      ],
    });
    expect(proposal.guardrailReport.passed).toBe(false);
    expect(check(proposal.guardrailReport, "dag").status).toBe("fail");

    // 改为合法顺序 A -> M -> B：6 维护栏通过，落库后两条边生效，回滚后连同任务一起清除
    const fixed = await updateProposalDraft(owner.id, proposal.id, {
      operations: [
        { kind: "create_task", title: "中间任务 M", priority: "medium" },
        { kind: "edit_links", predecessorId: taskA.id, add: [DRAFT_PARENT_TASK_ID], remove: [] },
        { kind: "edit_links", predecessorId: DRAFT_PARENT_TASK_ID, add: [taskB.id], remove: [] },
      ],
    });
    expect(fixed.guardrailReport.passed).toBe(true);

    const committed = await decideProposal(owner.id, proposal.id, {
      action: "commit",
      channel: "board_ghost",
    });
    expect(committed.proposal.status).toBe("committed");
    const depsAfterCommit = await listProjectDependencies(owner.id, project.id);
    // 原 A->B + 新 A->M + 新 M->B = 3 条边
    expect(depsAfterCommit).toHaveLength(3);

    const rolled = await decideProposal(owner.id, proposal.id, {
      action: "rollback",
      channel: "board_ghost",
    });
    expect(rolled.proposal.status).toBe("pending");
    const depsAfterRollback = await listProjectDependencies(owner.id, project.id);
    // 回滚后仅剩原 A->B
    expect(depsAfterRollback).toHaveLength(1);
    expect(depsAfterRollback[0]).toEqual({ predecessorId: taskA.id, successorId: taskB.id });
  });
});
