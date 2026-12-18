import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  aiProposals,
  apiTokens,
  approvalRequests,
  conversations,
  dmGroupMessages,
  dmGroups,
  dmMessages,
  libraries,
  libraryFolders,
  libraryItems,
  messageTags,
  messages,
  personalContexts,
  projects,
  resourceUsages,
  skills,
  taskAttachments,
  taskPlans,
  tasks,
  teamMembers,
  teams,
  userTaskPins,
  users,
} from "@/db/schema";
import { createUser } from "@/lib/user";
import {
  createGuestAccount,
  convertGuestToFormal,
  createGuestCookieValue,
  verifyGuestCookieValue,
  guestCookieName,
  GUEST_DURATION_MS,
} from "@/lib/guest";
import { cleanupExpiredGuests, deleteGuestAccount } from "@/lib/guest-cleanup";
import { createTeam } from "@/lib/team";
import { createProject } from "@/lib/project";
import { findUserByUsername, getDmPeer } from "@/lib/dm";
import { createGroup } from "@/lib/group-chat";
import { joinTeam } from "@/lib/team";
import { verifyPassword } from "@/lib/password";
import { syncPersonalLibrary } from "@/lib/library/sync";
import { getWelcomeActivityHeatmap } from "@/lib/welcome-activity";
import { createLibraryFolder, ensureLibrary } from "@/lib/library/folders";
import { blobPath } from "@/lib/blob-store";
import { resetDb } from "./helpers";

describe("免注册体验账号", () => {
  beforeEach(resetDb);

  it("一键创建体验账号：5 小时有效期 + 示例项目/任务/附件 + 未看过教程", async () => {
    const before = Date.now();
    const guest = await createGuestAccount();

    const [row] = await db.select().from(users).where(eq(users.id, guest.id));
    expect(row.email).toMatch(/^guest-.*@guest\.local$/);
    expect(row.name).toMatch(/^体验用户-/);
    expect(row.tutorialSeenAt).toBeNull();
    expect(row.guestExpiresAt).not.toBeNull();
    const remaining = row.guestExpiresAt!.getTime() - before;
    expect(remaining).toBeGreaterThan(GUEST_DURATION_MS - 5000);
    expect(remaining).toBeLessThanOrEqual(GUEST_DURATION_MS + 1000);

    const teamsRows = await db
      .select({ id: teams.id })
      .from(teams)
      .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.userId, guest.id));
    expect(teamsRows).toHaveLength(1);
    const projectRows = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.teamId, teamsRows[0].id));
    expect(projectRows).toHaveLength(2);
    const tasksRows = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(eq(tasks.projectId, projectRows[0].id));
    expect(tasksRows.length).toBeGreaterThan(0);
    const attachments = await db.select({ id: taskAttachments.id }).from(taskAttachments);
    expect(attachments.length).toBeGreaterThan(0);

    expect(guest.token).toBeTruthy();
    expect(guestCookieName()).toContain("guest-token");
  }, 15_000);

  it("签名 cookie 凭证可防篡改并校验过期", async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    const token = createGuestCookieValue("00000000-0000-4000-8000-000000000001", expiresAt);
    expect(verifyGuestCookieValue(token)?.userId).toBe("00000000-0000-4000-8000-000000000001");
    expect(verifyGuestCookieValue(`${token}x`)).toBeNull();
    expect(verifyGuestCookieValue(token.replace(/\.[^.]+$/, ".tampered"))).toBeNull();
    const past = createGuestCookieValue(
      "00000000-0000-4000-8000-000000000001",
      new Date(Date.now() - 1000),
    );
    expect(verifyGuestCookieValue(past)).toBeNull();
  });

  it("体验账号转正式账号：保留全部数据、补全邮箱密码并可直接登录", async () => {
    const guest = await createGuestAccount();
    const teamsBefore = await db
      .select({ id: teams.id })
      .from(teams)
      .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.userId, guest.id));
    const projectsBefore = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.teamId, teamsBefore[0].id));

    const updated = await convertGuestToFormal(guest.id, {
      email: "Converted@Example.com",
      password: "newpassword123",
      name: "转正用户",
      identity: "teacher",
    });
    expect(updated.email).toBe("converted@example.com");

    const [row] = await db.select().from(users).where(eq(users.id, guest.id));
    expect(row.guestExpiresAt).toBeNull();
    expect(row.email).toBe("converted@example.com");
    expect(row.name).toBe("转正用户");
    expect(row.identity).toBe("teacher");
    expect(await verifyPassword("newpassword123", row.passwordHash)).toBe(true);

    const projectsAfter = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.teamId, teamsBefore[0].id));
    expect(projectsAfter.map((p) => p.id).sort()).toEqual(projectsBefore.map((p) => p.id).sort());

    // 示例成员随体验账号一起转为正式成员，不会在 5 小时后被过期清理
    const samplePeers = await db
      .select({ id: users.id, guestExpiresAt: users.guestExpiresAt })
      .from(users)
      .where(sql`${users.email} like ${`sample-${guest.id}-%@guest.local`}`);
    expect(samplePeers).toHaveLength(3);
    expect(samplePeers.every((peer) => peer.guestExpiresAt === null)).toBe(true);

    // 转正后不能再作为体验账号删除
    expect(await deleteGuestAccount(guest.id)).toBe(false);
  });

  it("转正式账号校验邮箱/用户名唯一性", async () => {
    const existing = await createUser({
      email: "taken@example.com",
      password: "password123",
      name: "taken_name",
    });
    expect(existing.id).toBeTruthy();
    const guest = await createGuestAccount();
    await expect(
      convertGuestToFormal(guest.id, {
        email: "taken@example.com",
        password: "newpassword123",
        name: "newname",
        identity: "student",
      }),
    ).rejects.toThrow("该邮箱已被注册");
    await expect(
      convertGuestToFormal(guest.id, {
        email: "free@example.com",
        password: "newpassword123",
        name: "taken_name",
        identity: "student",
      }),
    ).rejects.toThrow("该用户名已被使用");
  });

  it("到期清理只删除体验账号数据，正式账号不受影响", async () => {
    const formal = await createUser({
      email: "formal@example.com",
      password: "password123",
      name: "formal_user",
    });
    const formalTeam = await createTeam(formal.id, "正式团队");
    const formalProject = await createProject(formal.id, formalTeam.id, { name: "正式项目" });

    const guest = await createGuestAccount();
    const guestTeams = await db
      .select({ id: teams.id })
      .from(teams)
      .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.userId, guest.id));
    const guestTeamId = guestTeams[0].id;

    await db
      .update(users)
      .set({ guestExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(users.id, guest.id));

    const removed = await cleanupExpiredGuests();
    expect(removed).toBe(1);

    expect(await db.select().from(users).where(eq(users.id, guest.id))).toHaveLength(0);
    expect(await db.select().from(teams).where(eq(teams.id, guestTeamId))).toHaveLength(0);
    expect(
      await db.select().from(projects).where(eq(projects.teamId, guestTeamId)),
    ).toHaveLength(0);

    expect(await db.select().from(users).where(eq(users.id, formal.id))).toHaveLength(1);
    expect(await db.select().from(teams).where(eq(teams.id, formalTeam.id))).toHaveLength(1);
    expect(
      await db.select().from(projects).where(eq(projects.id, formalProject.id)),
    ).toHaveLength(1);
  });

  it("到期清理会删除体验账号的资源库（含嵌套文件夹）与磁盘附件", async () => {
    const guest = await createGuestAccount();
    const lib = await ensureLibrary({ kind: "personal", userId: guest.id });
    await syncPersonalLibrary(guest.id);
    const parent = await createLibraryFolder(
      guest.id,
      { kind: "personal", userId: guest.id },
      null,
      "外层",
    );
    await createLibraryFolder(
      guest.id,
      { kind: "personal", userId: guest.id },
      parent.id,
      "内层",
    );
    const items = await db
      .select()
      .from(libraryItems)
      .where(eq(libraryItems.libraryId, lib.id));
    expect(items.length).toBeGreaterThan(0);
    const key = items[0].currentStorageKey;
    expect(fs.existsSync(blobPath(key))).toBe(true);
    const foldersBefore = await db
      .select()
      .from(libraryFolders)
      .where(eq(libraryFolders.libraryId, lib.id));
    expect(foldersBefore.length).toBeGreaterThan(0);

    await db
      .update(users)
      .set({ guestExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(users.id, guest.id));
    expect(await cleanupExpiredGuests()).toBe(1);
    expect(await db.select().from(libraries).where(eq(libraries.id, lib.id))).toHaveLength(0);
    expect(
      await db.select().from(libraryItems).where(eq(libraryItems.libraryId, lib.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(libraryFolders).where(eq(libraryFolders.libraryId, lib.id)),
    ).toHaveLength(0);
    expect(fs.existsSync(blobPath(key))).toBe(false);
  });

  it("体验账号预置群聊、私信、幽灵卡片、资源占用、待办审批与多类型资源库文件", async () => {
    const guest = await createGuestAccount();
    const [guestTeam] = await db
      .select({ id: teams.id })
      .from(teams)
      .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.userId, guest.id));
    const projectRows = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.teamId, guestTeam.id));
    const eventProject = projectRows.find((p) => p.name.includes("校园活动策划"))!;
    const readingProject = projectRows.find((p) => p.name.includes("读书分享会"))!;

    const peers = await db
      .select({ id: users.id, guestExpiresAt: users.guestExpiresAt })
      .from(users)
      .where(sql`${users.email} like ${`sample-${guest.id}-%@guest.local`}`);
    expect(peers).toHaveLength(3);
    expect(peers.every((p) => p.guestExpiresAt !== null)).toBe(true);

    const [group] = await db
      .select()
      .from(dmGroups)
      .where(and(eq(dmGroups.ownerId, guest.id), eq(dmGroups.name, "校园活动策划讨论群")));
    expect(group).toBeTruthy();
    const groupMessages = await db
      .select({ id: dmGroupMessages.id })
      .from(dmGroupMessages)
      .where(eq(dmGroupMessages.groupId, group.id));
    expect(groupMessages.length).toBeGreaterThanOrEqual(5);

    const dms = await db
      .select({ id: dmMessages.id })
      .from(dmMessages)
      .where(or(eq(dmMessages.senderId, guest.id), eq(dmMessages.recipientId, guest.id)));
    expect(dms.length).toBeGreaterThanOrEqual(3);

    const proposals = await db
      .select()
      .from(aiProposals)
      .where(eq(aiProposals.projectId, eventProject.id));
    const pendingProposals = proposals.filter((p) => p.status === "pending");
    expect(pendingProposals.length).toBeGreaterThanOrEqual(4);
    expect(new Set(pendingProposals.map((p) => p.source))).toEqual(
      new Set(["bot_watch", "mcp_external", "chat_ambient"]),
    );
    expect(pendingProposals.some((p) => p.panguAuditStatus === "flagged")).toBe(true);
    expect(
      pendingProposals.some(
        (p) =>
          Array.isArray(p.operationsJson) &&
          (p.operationsJson as { kind?: string }[]).some((op) => op.kind === "create_skill_draft"),
      ),
    ).toBe(true);

    const approvals = await db
      .select({ type: approvalRequests.type })
      .from(approvalRequests)
      .where(
        and(eq(approvalRequests.teamId, guestTeam.id), eq(approvalRequests.status, "pending")),
      );
    expect(new Set(approvals.map((a) => a.type))).toEqual(
      new Set(["task_done", "resource_usage"]),
    );

    const usages = await db
      .select({ endTime: resourceUsages.endTime })
      .from(resourceUsages)
      .where(eq(resourceUsages.teamId, guestTeam.id));
    expect(usages.length).toBeGreaterThanOrEqual(4);
    expect(usages.some((u) => u.endTime === null)).toBe(true);
    expect(usages.some((u) => u.endTime !== null)).toBe(true);

    const libs = await db
      .select({ id: libraries.id })
      .from(libraries)
      .where(or(eq(libraries.ownerId, guest.id), eq(libraries.teamId, guestTeam.id)));
    const items = await db
      .select({ filename: libraryItems.filename })
      .from(libraryItems)
      .where(
        inArray(
          libraryItems.libraryId,
          libs.map((l) => l.id),
        ),
      );
    const filenames = items.map((i) => i.filename);
    expect(filenames).toEqual(
      expect.arrayContaining([
        "活动策划书.docx",
        "活动分工表.xlsx",
        "活动宣传海报.png",
        "活动宣传方案.pptx",
        "活动场地平面图.pdf",
        "活动素材包.zip",
        "活动签到表.xlsx",
        "嘉宾邀请话术.md",
        "AI活动流程摘要.md",
        "AI读书分享会提纲.md",
      ]),
    );
    expect(filenames.some((name) => name.endsWith("-SKILL.md"))).toBe(true);

    // AI 助手示例对话：按项目归类（活动 / 读书 / 未指定）并带私有标签
    const sampleConversations = await db
      .select({
        id: conversations.id,
        title: conversations.title,
        category: conversations.category,
        contextProjectId: conversations.contextProjectId,
      })
      .from(conversations)
      .where(and(eq(conversations.ownerId, guest.id), eq(conversations.kind, "personal")));
    expect(sampleConversations).toHaveLength(3);
    expect(
      sampleConversations.some((c) => c.contextProjectId === eventProject.id),
    ).toBe(true);
    expect(
      sampleConversations.some((c) => c.contextProjectId === readingProject.id),
    ).toBe(true);
    expect(sampleConversations.some((c) => c.contextProjectId === null)).toBe(true);
    const sampleMessages = await db
      .select({ id: messages.id, role: messages.role })
      .from(messages)
      .where(
        inArray(
          messages.conversationId,
          sampleConversations.map((c) => c.id),
        ),
      );
    expect(sampleMessages.filter((m) => m.role === "assistant").length).toBeGreaterThanOrEqual(3);
    const sampleTags = await db
      .select({ tag: messageTags.tag })
      .from(messageTags)
      .where(eq(messageTags.userId, guest.id));
    expect(new Set(sampleTags.map((t) => t.tag))).toEqual(
      new Set(["活动进度", "风险", "分享会", "入门"]),
    );

    // 欢迎页 15 周热力图：示例活动分散在近两周，覆盖 5 档色阶且保留连续活跃
    const heatmap = await getWelcomeActivityHeatmap(guest.id, "Asia/Shanghai");
    expect(heatmap.activeDays).toBeGreaterThanOrEqual(8);
    expect(heatmap.streak).toBeGreaterThanOrEqual(7);
    const levels = new Set(heatmap.days.filter((d) => d.score > 0).map((d) => d.level));
    for (const level of [1, 2, 3, 4] as const) {
      expect(levels.has(level)).toBe(true);
    }

    expect(
      await db.select({ id: skills.id }).from(skills).where(eq(skills.userId, guest.id)),
    ).toHaveLength(1);
    expect(
      await db.select({ id: apiTokens.id }).from(apiTokens).where(eq(apiTokens.userId, guest.id)),
    ).toHaveLength(1);
    expect(
      await db
        .select({ id: personalContexts.id })
        .from(personalContexts)
        .where(eq(personalContexts.userId, guest.id)),
    ).toHaveLength(1);
    expect(
      await db
        .select({ taskId: userTaskPins.taskId })
        .from(userTaskPins)
        .where(eq(userTaskPins.userId, guest.id)),
    ).toHaveLength(1);
    const projectTasks = await db
      .select({ pinnedAt: tasks.pinnedAt })
      .from(tasks)
      .where(eq(tasks.projectId, eventProject.id));
    expect(projectTasks.some((t) => t.pinnedAt !== null)).toBe(true);
    const planRows = await db
      .select({ id: taskPlans.id })
      .from(taskPlans)
      .where(eq(taskPlans.userId, guest.id));
    expect(planRows.length).toBeGreaterThanOrEqual(2);
  });

  it("清理体验账号时一并删除示例成员与示例会话数据", async () => {
    const guest = await createGuestAccount();
    const [guestTeam] = await db
      .select({ id: teams.id })
      .from(teams)
      .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.userId, guest.id));
    const peerIds = (
      await db
        .select({ id: users.id })
        .from(users)
        .where(sql`${users.email} like ${`sample-${guest.id}-%@guest.local`}`)
    ).map((r) => r.id);
    expect(peerIds).toHaveLength(3);

    await db
      .update(users)
      .set({ guestExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(users.id, guest.id));
    expect(await cleanupExpiredGuests()).toBe(1);

    expect(
      await db.select({ id: users.id }).from(users).where(inArray(users.id, peerIds)),
    ).toHaveLength(0);
    expect(
      await db.select({ id: dmGroups.id }).from(dmGroups).where(eq(dmGroups.ownerId, guest.id)),
    ).toHaveLength(0);
    expect(
      await db.select({ id: dmMessages.id }).from(dmMessages).where(eq(dmMessages.senderId, guest.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.ownerId, guest.id)),
    ).toHaveLength(0);
    expect(
      await db.select({ id: messageTags.id }).from(messageTags).where(eq(messageTags.userId, guest.id)),
    ).toHaveLength(0);
    const [teamProposals] = await db
      .select({ id: aiProposals.id })
      .from(aiProposals)
      .innerJoin(projects, eq(aiProposals.projectId, projects.id))
      .where(eq(projects.teamId, guestTeam.id));
    expect(teamProposals).toBeUndefined();
  });

  it("体验账号与正式账号在私信/群聊/团队层面互相隔离", async () => {
    const formal = await createUser({
      email: "formal2@example.com",
      password: "password123",
      name: "formal2",
    });
    const formalTeam = await createTeam(formal.id, "正式团队2");
    const guest = await createGuestAccount();
    const [guestRow] = await db.select().from(users).where(eq(users.id, guest.id));
    const [guestTeam] = await db
      .select({ id: teams.id, inviteCode: teams.inviteCode })
      .from(teams)
      .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.userId, guest.id));

    await expect(findUserByUsername(formal.id, guestRow.name)).rejects.toThrow("用户不存在");
    await expect(findUserByUsername(guest.id, "formal2")).rejects.toThrow("用户不存在");
    await expect(getDmPeer(formal.id, guest.id)).rejects.toThrow("用户不存在");
    await expect(createGroup(formal.id, "跨池群", [guest.id])).rejects.toThrow("成员不存在");
    await expect(joinTeam(formal.id, guestTeam.inviteCode)).rejects.toThrow("邀请码无效");
    const [formalTeamRow] = await db
      .select({ inviteCode: teams.inviteCode })
      .from(teams)
      .where(eq(teams.id, formalTeam.id));
    await expect(joinTeam(guest.id, formalTeamRow.inviteCode)).rejects.toThrow("体验账号");
  });
});
