import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";

const generateTextMock = vi.hoisted(() =>
  vi.fn(async () => ({
    text: JSON.stringify({
      shouldPropose: true,
      title: "自动提取任务",
      reasoning: "明确分工",
      operations: [{ kind: "create_task", title: "完成登录模块上线" }],
    }),
  })),
);

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: generateTextMock,
  };
});

import { db } from "@/db";
import { aiProposals } from "@/db/schema";
import { ForbiddenError } from "@/lib/errors";
import {
  createGroup,
  listGroupConversations,
  openGroupConversation,
  sendGroupMessage,
  setGroupAiSentinel,
} from "@/lib/group-chat";
import { maybeCreateChatProposal } from "@/lib/proposals/chat-sentinel";
import { createTeam } from "@/lib/team";
import { createProject } from "@/lib/project";
import { createUser } from "@/lib/user";
import { resetDb } from "./helpers";

async function seedUser(name: string, email: string) {
  const u = await createUser({ email, password: "password123", name });
  return { id: u.id, name: u.name };
}

describe("群聊 AI 听诊开关与触发拦截", () => {
  beforeEach(async () => {
    await resetDb();
    generateTextMock.mockClear();
  });

  it("群聊默认开启 AI 听诊，所有群成员均可切换，非成员无权修改", async () => {
    const owner = await seedUser("甲", "sentinel-a@example.com");
    const member = await seedUser("乙", "sentinel-b@example.com");
    const outsider = await seedUser("丙", "sentinel-c@example.com");

    const created = await createGroup(owner.id, "听诊测试群", [member.id]);
    expect(created.aiSentinelEnabled).toBe(true);

    const initialConvs = await listGroupConversations(member.id);
    expect(initialConvs[0]?.aiSentinelEnabled).toBe(true);

    // 普通群成员可以关闭开关
    const offRes = await setGroupAiSentinel(member.id, created.id, false);
    expect(offRes).toEqual({ groupId: created.id, aiSentinelEnabled: false });

    const ownerViewAfterOff = await openGroupConversation(owner.id, created.id);
    expect(ownerViewAfterOff.group.aiSentinelEnabled).toBe(false);

    const convsAfterOff = await listGroupConversations(owner.id);
    expect(convsAfterOff[0]?.aiSentinelEnabled).toBe(false);

    // 群主可以重新开启
    const onRes = await setGroupAiSentinel(owner.id, created.id, true);
    expect(onRes).toEqual({ groupId: created.id, aiSentinelEnabled: true });

    const memberViewAfterOn = await openGroupConversation(member.id, created.id);
    expect(memberViewAfterOn.group.aiSentinelEnabled).toBe(true);

    // 非群成员无权修改
    await expect(setGroupAiSentinel(outsider.id, created.id, false)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("aiSentinelEnabled 为 false 时跳过 AI 听诊触发，不调用大模型也不生成提案", async () => {
    const prevApiKey = process.env.HUAWEI_MAAS_API_KEY;
    process.env.HUAWEI_MAAS_API_KEY = "test-maas-key";

    try {
      const owner = await seedUser("甲", "sentinel-llm-a@example.com");
      const member = await seedUser("乙", "sentinel-llm-b@example.com");
      const team = await createTeam(owner.id, "听诊研发队");
      await createProject(owner.id, team.id, { name: "听诊测试群项目" });

      const group = await createGroup(owner.id, "听诊测试群项目", [member.id]);
      await setGroupAiSentinel(member.id, group.id, false);

      const content = "乙负责周五前完成登录模块上线并提交测试报告";
      const messageId = await sendGroupMessage(owner.id, group.id, { content });

      // 直接调用入口函数，验证硬拦截生效
      await maybeCreateChatProposal({
        actorId: owner.id,
        groupId: group.id,
        messageId,
        content,
      });

      expect(generateTextMock).not.toHaveBeenCalled();

      const proposals = await db
        .select({ id: aiProposals.id })
        .from(aiProposals)
        .where(eq(aiProposals.groupId, group.id));
      expect(proposals).toHaveLength(0);
    } finally {
      if (prevApiKey === undefined) delete process.env.HUAWEI_MAAS_API_KEY;
      else process.env.HUAWEI_MAAS_API_KEY = prevApiKey;
    }
  });
});
