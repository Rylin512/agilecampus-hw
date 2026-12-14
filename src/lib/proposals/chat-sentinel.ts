import { and, desc, eq, inArray } from "drizzle-orm";
import { generateText } from "ai";
import { z } from "zod";
import { db } from "@/db";
import {
  aiProposals,
  dmGroupMembers,
  dmGroups,
  projects,
  teamMembers,
} from "@/db/schema";
import { runWithModelFallback } from "@/lib/agent/model";
import { getProjectForUser } from "@/lib/project";
import { submitProposal } from "./service";

const ACTION_CUES =
  /(负责|完成|提交|截止|上线|修复|整理|调研|开发|测试|产出|交付|周四|周五|周六|周日|明天|后天|本周)/;
const CONSENSUS_CUES =
  /(统一|约定|以后都|今后|最佳实践|结论|规范|标准|口径|流程|默认)/;

const skillDraftSchema = z.object({
  shouldPropose: z.boolean().optional(),
  title: z.string().min(1).max(120),
  reasoning: z.string().max(800).optional(),
  name: z.string().min(1).max(64),
  description: z.string().min(1).max(300),
  instructions: z.string().min(1).max(20_000),
});

const draftSchema = z.object({
  shouldPropose: z.boolean().optional(),
  title: z.string().min(1).max(120),
  reasoning: z.string().max(800).optional(),
  operations: z
    .array(
      z.object({
        kind: z.literal("create_task"),
        title: z.string().min(1).max(120),
        description: z.string().max(1000).optional(),
        priority: z.enum(["low", "medium", "high"]).optional(),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      }),
    )
    .min(1)
    .max(3),
});

function jsonPayload(text: string): unknown | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const raw = (fenced?.[1] ?? text).trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

function parseSkillDraft(text: string): z.infer<typeof skillDraftSchema> | null {
  const payload = jsonPayload(text);
  if (payload === null) return null;
  const parsed = skillDraftSchema.safeParse(payload);
  if (!parsed.success || parsed.data.shouldPropose === false) return null;
  return parsed.data;
}

function parseDraft(text: string): z.infer<typeof draftSchema> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const raw = (fenced?.[1] ?? text).trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = draftSchema.safeParse(JSON.parse(raw.slice(start, end + 1)));
    if (!parsed.success) return null;
    if (parsed.data.shouldPropose === false) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

/**
 * TOP 6 群聊听诊：从一条群消息中提取明确的口头分工，生成 chat_ambient 幽灵提案。
 *
 * 非阻塞：由 sendGroupMessage 的尾部钩子 fire-and-forget 调用；模型不可用、
 * 解析失败或没有明确动作时静默跳过，绝不影响消息发送。
 */
export async function maybeCreateChatProposal(input: {
  actorId: string;
  groupId: string;
  messageId: string;
  content: string;
}): Promise<void> {
  if (!process.env.HUAWEI_MAAS_API_KEY?.trim()) return;
  const content = input.content.trim();
  if (content.length < 6) return;
  const actionCue = ACTION_CUES.test(content);
  const consensusCue = CONSENSUS_CUES.test(content);
  if (!actionCue && !consensusCue) return;

  const [existing] = await db
    .select({ id: aiProposals.id })
    .from(aiProposals)
    .where(eq(aiProposals.sourceMessageId, input.messageId));
  if (existing) return;

  const [group] = await db
    .select({ id: dmGroups.id, name: dmGroups.name })
    .from(dmGroups)
    .where(eq(dmGroups.id, input.groupId));
  if (!group) return;
  const memberRows = await db
    .select({ userId: dmGroupMembers.userId })
    .from(dmGroupMembers)
    .where(eq(dmGroupMembers.groupId, input.groupId));
  if (!memberRows.some((row) => row.userId === input.actorId)) return;

  const candidates = await db
    .select({
      id: projects.id,
      name: projects.name,
      teamId: projects.teamId,
      createdAt: projects.createdAt,
    })
    .from(projects)
    .innerJoin(teamMembers, eq(projects.teamId, teamMembers.teamId))
    .where(and(eq(projects.status, "active"), eq(teamMembers.userId, input.actorId)))
    .orderBy(desc(projects.createdAt));
  const writable = [];
  for (const project of candidates) {
    const access = await getProjectForUser(input.actorId, project.id).catch(() => null);
    if (access && (access.role === "admin" || access.role === "student")) writable.push(project);
  }
  if (writable.length === 0) return;

  const lowerGroup = group.name.toLowerCase();
  const lowerContent = content.toLowerCase();
  let target =
    writable.find(
      (p) =>
        lowerGroup.includes(p.name.toLowerCase()) || lowerContent.includes(p.name.toLowerCase()),
    ) ?? null;

  if (!target) {
    const memberIds = memberRows.map((row) => row.userId);
    const teamRows = memberIds.length
      ? await db
          .select({ userId: teamMembers.userId, teamId: teamMembers.teamId })
          .from(teamMembers)
          .where(inArray(teamMembers.userId, memberIds))
      : [];
    const overlap = new Map<string, number>();
    for (const row of teamRows) overlap.set(row.teamId, (overlap.get(row.teamId) ?? 0) + 1);
    target =
      [...writable].sort(
        (a, b) => (overlap.get(b.teamId) ?? 0) - (overlap.get(a.teamId) ?? 0),
      )[0] ?? null;
  }
  if (!target) return;

  if (consensusCue) {
    // 盘古不可用时自动换另一套 API；两边都失败按下面的调用链抛出，由上层记录并跳过
    const skillResult = await runWithModelFallback((model) =>
      generateText({
        model,
        temperature: 0,
        prompt: [
          "你是 AgileCampus 的群聊技术共识沉淀器。只提取群聊中已经形成、可复用的技术做法/规范。",
          "没有明确共识就返回 {\"shouldPropose\":false}；不要从普通讨论里脑补规范。",
          "输出 JSON：{shouldPropose,title,reasoning,name,description,instructions}。",
          "name ≤64 字；description ≤300 字，说明何时使用；instructions ≤20000 字，写成可执行步骤。",
          "",
          `群名：${group.name}`,
          `消息：${content}`,
        ].join("\n"),
      }),
    );
    const skill = parseSkillDraft(skillResult.text);
    if (!skill) return;
    await submitProposal({
      actorId: input.actorId,
      projectId: target.id,
      groupId: input.groupId,
      sourceMessageId: input.messageId,
      source: "chat_ambient",
      agentLabel: "盘古群聊听诊 Bot",
      triggerEvent: "chat.consensus_detected",
      title: skill.title,
      reasoning: skill.reasoning ?? "",
      operations: [
        {
          kind: "create_skill_draft",
          name: skill.name,
          description: skill.description,
          instructions: skill.instructions,
        },
      ],
    });
    return;
  }

  const result = await runWithModelFallback((model) =>
    generateText({
      model,
      temperature: 0,
      prompt: [
        "你是 AgileCampus 的群聊听诊器。只提取消息中【已经明确】的分工：有交付物、责任人或有截止时间。",
        "没有明确可执行动作就返回 {\"shouldPropose\":false}。不要补造消息里没有的信息。",
        "输出 JSON：{shouldPropose,title,reasoning,operations:[{kind:\"create_task\",title,description?,priority?,dueDate?}]}",
        "dueDate 必须是 YYYY-MM-DD；无法确定就省略。最多 3 个任务。",
        "",
        `群名：${group.name}`,
        `消息：${content}`,
      ].join("\n"),
    }),
  );
  const draft = parseDraft(result.text);
  if (!draft) return;

  await submitProposal({
    actorId: input.actorId,
    projectId: target.id,
    groupId: input.groupId,
    sourceMessageId: input.messageId,
    source: "chat_ambient",
    agentLabel: "盘古群聊听诊 Bot",
    triggerEvent: "chat.action_detected",
    title: draft.title,
    reasoning: draft.reasoning ?? "",
    operations: draft.operations,
  });
}
