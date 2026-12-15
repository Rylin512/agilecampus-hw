import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import {
  aiProposals,
  approvalRequests,
  dmGroupMessages,
  dmGroups,
  libraries,
  libraryItems,
  libraryOperations,
  librarySourceLinks,
  libraryVersions,
  projectComments,
  taskComments,
} from "@/db/schema";
import { createUser } from "@/lib/user";
import { createTeam, joinTeam } from "@/lib/team";
import { createProject } from "@/lib/project";
import { createTask, updateTask } from "@/lib/task";
import { uploadAttachment } from "@/lib/attachment";
import { PROJECT_SKILL_SOURCE_TYPE } from "@/lib/library/project-skill";
import {
  computeDayScore,
  getWelcomeActivityHeatmap,
  scoreToActivityLevel,
  WELCOME_HEATMAP_DAYS,
} from "@/lib/welcome-activity";
import { resetDb } from "./helpers";

const TZ = "Asia/Shanghai";

async function makeUser(email: string) {
  return createUser({ email, password: "password123", name: email.split("@")[0] });
}

describe("welcome-activity 15周热力图聚合", () => {
  beforeEach(resetDb);

  it("纯函数分档边界（0 / 1-3 / 4-7 / 8-11 / 12+）与沟通每日3分封顶", () => {
    expect(scoreToActivityLevel(0)).toBe(0);
    expect(scoreToActivityLevel(1)).toBe(1);
    expect(scoreToActivityLevel(3)).toBe(1);
    expect(scoreToActivityLevel(4)).toBe(2);
    expect(scoreToActivityLevel(7)).toBe(2);
    expect(scoreToActivityLevel(8)).toBe(3);
    expect(scoreToActivityLevel(11)).toBe(3);
    expect(scoreToActivityLevel(12)).toBe(4);
    expect(scoreToActivityLevel(30)).toBe(4);

    // 沟通 10 次仍按 3 分封顶
    expect(
      computeDayScore({
        mainTasksDone: 1, // +4
        subtasksDone: 1, // +2
        workflowActions: 1, // +2
        artifactActions: 1, // +2
        collabRaw: 10, // cap +3
      }),
    ).toBe(13);
  });

  it("准确计分 5 类事件、区分主/子任务防重、沟通每日封顶 3 分且跨用户隔离", async () => {
    const owner = await makeUser("owner@example.com");
    const peer = await makeUser("peer@example.com");
    const team = await createTeam(owner.id, "敏捷实验室");
    await joinTeam(peer.id, team.inviteCode);
    const project = await createProject(owner.id, team.id, { name: "热力图验证项目" });

    // 1) 主任务推进状态（+2）+ 完成主任务（+4）；同时挂载子任务完成（+2）
    const mainTask = await createTask(owner.id, project.id, {
      title: "主任务 A",
      requireApproval: false,
    });
    const subTask = await createTask(owner.id, project.id, {
      title: "子任务 A-1",
      parentTaskId: mainTask.id,
      requireApproval: false,
    });

    // 主任务：todo -> doing (+2)，再 -> done (+4)
    await updateTask(owner.id, mainTask.id, { status: "doing" });
    // 先单独完成子任务：产生 subtask_done (+2)，同时子任务自身 status->done 不应被算成主任务（parentTaskId 非空）
    await updateTask(owner.id, subTask.id, { status: "done" });
    await updateTask(owner.id, mainTask.id, { status: "done" });

    // 3b) 审批决定 (+2) & 3c) 拍板幽灵提案 (+2)
    await db.insert(approvalRequests).values({
      teamId: team.id,
      requesterId: peer.id,
      type: "task_done",
      taskId: mainTask.id,
      status: "approved",
      approverId: owner.id,
      decidedAt: new Date(),
    });
    await db.insert(aiProposals).values({
      projectId: project.id,
      source: "bot_watch",
      agentLabel: "盘古守望",
      triggerEvent: "task.delayed",
      actorId: peer.id,
      status: "committed",
      title: "测试提案",
      operationsJson: [],
      guardrailReportJson: {},
      decidedById: owner.id,
      decidedChannel: "board_ghost",
      decidedAt: new Date(),
    });

    // 4a) 上传任务附件 (+2)
    await uploadAttachment(owner.id, mainTask.id, {
      filename: "实验记录.txt",
      mimeType: "text/plain",
      data: Buffer.from("hello", "utf8"),
    });

    // 5) 评论与群聊共 5 条，合并封顶 +3
    const [group] = await db
      .insert(dmGroups)
      .values({ name: "讨论群", ownerId: owner.id })
      .returning();
    await db.insert(taskComments).values([
      { taskId: mainTask.id, authorId: owner.id, content: "评论 1" },
      { taskId: mainTask.id, authorId: owner.id, content: "评论 2" },
    ]);
    await db.insert(projectComments).values([
      { projectId: project.id, authorId: owner.id, content: "项目留言 1" },
    ]);
    await db.insert(dmGroupMessages).values([
      { groupId: group.id, senderId: owner.id, content: "群消息 1" },
      { groupId: group.id, senderId: owner.id, content: "群消息 2" },
      // 同伴发的消息不应计入 owner
      { groupId: group.id, senderId: peer.id, content: "同伴消息" },
    ]);

    const ownerHm = await getWelcomeActivityHeatmap(owner.id, TZ);
    expect(ownerHm.days).toHaveLength(WELCOME_HEATMAP_DAYS);
    const todayCell = ownerHm.days[ownerHm.days.length - 1];

    expect(todayCell.counts.mainTasksDone).toBe(1); // +4
    expect(todayCell.counts.subtasksDone).toBe(1); // +2
    expect(todayCell.counts.workflowActions).toBe(3); // 状态推进 1 + 审批 1 + 提案 1 = +6
    expect(todayCell.counts.artifactActions).toBe(1); // 附件 1 = +2
    expect(todayCell.counts.collabRaw).toBe(5); // 封顶 +3
    expect(todayCell.score).toBe(4 + 2 + 6 + 2 + 3); // 17
    expect(todayCell.level).toBe(4);
    expect(ownerHm.activeDays).toBe(1);
    expect(ownerHm.streak).toBe(1);

    // 跨用户隔离：peer 只发了 1 条群聊消息，得 1 分
    const peerHm = await getWelcomeActivityHeatmap(peer.id, TZ);
    const peerToday = peerHm.days[peerHm.days.length - 1];
    expect(peerToday.counts.collabRaw).toBe(1);
    expect(peerToday.score).toBe(1);
    expect(peerToday.level).toBe(1);
  });

  it("project_skill 绑定版本（含「团队名-项目名-SKILL.md」）准确计分且与 library_operations 去重", async () => {
    const owner = await makeUser("skill-owner@example.com");
    const team = await createTeam(owner.id, "星海团队");
    const project = await createProject(owner.id, team.id, { name: "火星探测" });

    const [lib] = await db
      .insert(libraries)
      .values({ kind: "team", teamId: team.id })
      .returning();

    // 模拟真实「团队名-项目名-SKILL.md」文件，不写死 filename = 'SKILL.md'
    const [skillItem] = await db
      .insert(libraryItems)
      .values({
        libraryId: lib.id,
        filename: "星海团队-火星探测-SKILL.md",
        mimeType: "text/markdown",
        size: 128,
        currentVersion: 2,
        currentStorageKey: "blob-skill-v2",
        origin: "ai",
        createdById: owner.id,
      })
      .returning();

    await db.insert(librarySourceLinks).values({
      libraryId: lib.id,
      itemId: skillItem.id,
      sourceType: PROJECT_SKILL_SOURCE_TYPE,
      sourceId: project.id,
      mode: "live",
      origin: "agent",
      createdById: owner.id,
    });

    // v1：仅写 library_versions（模拟 project-skill.ts 路径）→ 应计 +2
    const yesterday = new Date(Date.now() - 86_400_000);
    await db.insert(libraryVersions).values({
      libraryId: lib.id,
      itemId: skillItem.id,
      version: 1,
      filename: skillItem.filename,
      mimeType: "text/markdown",
      size: 64,
      storageKey: "blob-skill-v1",
      note: "initial",
      origin: "ai",
      createdById: owner.id,
      createdAt: yesterday,
    });

    // v2：今天既写 library_versions 又写 library_operations（模拟在线编辑保存）→ 必须去重，只计 1 次 +2
    const now = new Date();
    await db.insert(libraryVersions).values({
      libraryId: lib.id,
      itemId: skillItem.id,
      version: 2,
      filename: skillItem.filename,
      mimeType: "text/markdown",
      size: 128,
      storageKey: "blob-skill-v2",
      note: "manual",
      origin: "edit",
      createdById: owner.id,
      createdAt: now,
    });
    await db.insert(libraryOperations).values({
      libraryId: lib.id,
      itemId: skillItem.id,
      actorId: owner.id,
      actorName: owner.name,
      type: "doc_saved",
      newValue: skillItem.filename,
      note: "v2",
      createdAt: now,
    });
    // 非产出类操作（删除）不应计分
    await db.insert(libraryOperations).values({
      libraryId: lib.id,
      itemId: skillItem.id,
      actorId: owner.id,
      actorName: owner.name,
      type: "item_deleted",
      newValue: skillItem.filename,
      createdAt: now,
    });

    const hm = await getWelcomeActivityHeatmap(owner.id, TZ, now);
    const yesterdayCell = hm.days[hm.days.length - 2];
    const todayCell = hm.days[hm.days.length - 1];

    expect(yesterdayCell.counts.artifactActions).toBe(1);
    expect(yesterdayCell.score).toBe(2);
    expect(todayCell.counts.artifactActions).toBe(1); // 去重后只计 1 次，且 item_deleted 未计入
    expect(todayCell.score).toBe(2);
    expect(hm.activeDays).toBe(2);
    expect(hm.streak).toBe(2);
  });
});
