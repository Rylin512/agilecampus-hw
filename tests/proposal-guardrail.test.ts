import { beforeEach, describe, expect, it } from "vitest";
import { createUser } from "@/lib/user";
import { createTeam } from "@/lib/team";
import { createProject } from "@/lib/project";
import { createTask, setTaskSuccessors } from "@/lib/task";
import { runGuardrail } from "@/lib/proposals/guardrail";
import { decideProposal, submitProposal } from "@/lib/proposals/service";
import { db } from "@/db";
import { aiProposals, skills, tasks } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { ProposalOperation } from "@/lib/proposals/types";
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
    expect(rolledBack.proposal.status).toBe("rolled_back");
    const [afterRollback] = await db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(afterRollback.title).toBe("原始标题");
  });
});

describe("P1 skill proposal", () => {
  it("create_skill_draft 可落库并可回滚删除", async () => {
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
    expect(rolledBack.proposal.status).toBe("rolled_back");
    const remaining = await db.select().from(skills).where(eq(skills.userId, owner.id));
    expect(remaining).toHaveLength(0);
  });
});
