import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import { and, asc, eq, inArray, like, sql } from "drizzle-orm";
import JSZip from "jszip";
import { db } from "@/db";
import {
  conversations,
  dmAttachments,
  dmGroupMembers,
  dmGroupMessages,
  dmMessages,
  messages,
  projectComments,
  taskActivities,
  taskAttachments,
  taskComments,
  tasks,
  teamMembers,
  users,
} from "@/db/schema";
import { hashPassword } from "./password";
import { addDays } from "./time";
import { createTask, togglePersonalTaskPin, toggleProjectTaskPin, updateTask } from "./task";
import { uploadAttachment } from "./attachment";
import { createResourceUsage } from "./resource";
import { requestResourceUsage, requestTaskCompletion } from "./approval";
import { sendDm } from "./dm";
import { createGroup } from "./group-chat";
import { syncGroupFileToLibrary } from "./group-files";
import { syncPersonalLibrary, syncTeamLibrary } from "./library/sync";
import { ensureProjectSkillFile } from "./library/project-skill";
import { submitProposal } from "./proposals/service";
import { createSkill } from "./skill";
import { createApiToken } from "./api-token";
import { createPersonalContext } from "./personal-context";
import { createProjectComment, createTaskComment } from "./comment";
import { addTaskPlanSegment } from "./task-plan";
import { addMessageTag } from "./agent/message-tags";
import { saveAgentFile } from "./agent/files";
import { generateFile, type GeneratedFile } from "./agent/file-generate";

type GeneratedFileLike = { mimeType: string; data: Buffer };

type SampleFiles = {
  posterPng: Buffer;
  docx: GeneratedFile;
  pdf: GeneratedFile;
  pptx: GeneratedFile;
  assignmentXlsx: GeneratedFile;
  progressXlsx: GeneratedFile;
  signInXlsx: GeneratedFile;
  materialZip: Buffer;
};

let sampleFilesPromise: Promise<SampleFiles> | null = null;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** 生成一张 640×360 的示例活动海报 PNG（无需外部图片依赖，可在任意 Node 环境稳定渲染） */
function makeSamplePosterPng(width = 640, height = 360): Buffer {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 3;
      const t = x / width;
      const u = y / height;
      // 靛蓝到暖香的渐变底色
      let r = Math.round(52 + 180 * t + 22 * u);
      let g = Math.round(64 + 72 * (1 - u) + 30 * t);
      let b = Math.round(170 - 65 * t + 25 * u);
      // 中间画一条浅色横幅，让缩略图里也有可辨识的构图
      const band = Math.abs(u - 0.52) < 0.11 && x > width * 0.12 && x < width * 0.88;
      const inner = Math.abs(u - 0.52) < 0.07 && x > width * 0.18 && x < width * 0.82;
      if (band) {
        r = Math.min(255, r + 90);
        g = Math.min(255, g + 80);
        b = Math.min(255, b + 50);
      }
      if (inner) {
        r = Math.min(255, r + 45);
        g = Math.min(255, g + 35);
        b = Math.min(255, b + 25);
      }
      raw[i] = Math.max(0, Math.min(255, r));
      raw[i + 1] = Math.max(0, Math.min(255, g));
      raw[i + 2] = Math.max(0, Math.min(255, b));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 6 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function buildSampleFiles(): Promise<SampleFiles> {
  const [docx, pdf, pptx, assignmentXlsx, progressXlsx, signInXlsx, materialZip] =
    await Promise.all([
      generateFile({
        filename: "活动策划书.docx",
        content: [
          "# 校园活动策划书",
          "",
          "## 一、活动目标",
          "让更多同学了解并参与本次校园活动，提升社团影响力。",
          "",
          "## 二、活动流程",
          "- 签到与破冰",
          "- 主题分享",
          "- 互动体验",
          "- 总结与合影",
          "",
          "## 三、人员分工",
          "统筹负责整体进度，宣传负责海报与推文，后勤负责场地与物资。",
          "",
          "> 这是可在线编辑的 Word 示例文档，保存后会自动生成新的历史版本。",
        ].join("\n"),
      }),
      generateFile({
        filename: "活动场地平面图.pdf",
        content: [
          "# 学生活动中心 201 场地平面图",
          "",
          "## 区域划分",
          "- 入口签到处：门厅左侧",
          "- 主舞台与投影区：教室前方",
          "- 互动体验区：中后部两排桌椅",
          "- 物资暂存区：后门右侧",
          "",
          "> 示例 PDF 文件：可直接预览或下载。",
        ].join("\n"),
      }),
      generateFile({
        filename: "活动宣传方案.pptx",
        content: [
          "# 校园活动宣传方案",
          "",
          "## 宣传节奏",
          "- 活动前 7 天：发布预热海报与报名入口",
          "- 活动前 3 天：公众号推文与班级群提醒",
          "- 活动当天：现场签到与照片直播",
          "",
          "## 物料清单",
          "- 海报、桌牌、横幅、签到表",
          "- 互动打卡道具与纪念贴纸",
        ].join("\n"),
      }),
      generateFile({
        filename: "活动分工表.xlsx",
        sheets: [
          {
            name: "人员分工",
            headers: ["角色", "负责人", "职责", "截止时间"],
            rows: [
              ["统筹", "示例成员·林夏", "整体进度与现场协调", "活动前一天"],
              ["宣传", "示例成员·陈舟", "海报、推文与报名统计", "活动前三天"],
              ["后勤", "示例成员·周宁", "场地、物资与设备", "活动当天"],
            ],
          },
          {
            name: "预算明细",
            headers: ["项目", "预算(元)", "备注"],
            rows: [
              ["宣传物料", "200", "海报与横幅"],
              ["场地布置", "150", "气球与桌牌"],
              ["饮用水", "80", "按 50 人计"],
            ],
          },
        ],
      }),
      generateFile({
        filename: "报名进度统计表.xlsx",
        sheets: [
          {
            name: "报名统计",
            headers: ["日期", "报名人数", "备注"],
            rows: [
              ["周一", "12", "朋友圈预热"],
              ["周三", "28", "公众号推文"],
              ["周五", "41", "班级群转发"],
            ],
          },
        ],
      }),
      generateFile({
        filename: "活动签到表.xlsx",
        sheets: [
          {
            name: "签到表",
            headers: ["序号", "姓名", "学院", "签到时间"],
            rows: [
              ["1", "林夏", "计算机学院", "18:30"],
              ["2", "陈舟", "设计学院", "18:32"],
              ["3", "周宁", "自动化学院", "18:35"],
            ],
          },
        ],
      }),
      (async () => {
        const zip = new JSZip();
        zip.file(
          "活动素材清单.txt",
          [
            "校园活动素材包（示例压缩包）",
            "- 活动海报初稿.png",
            "- 活动宣传方案.pptx",
            "- 活动场地平面图.pdf",
          ].join("\n"),
        );
        return zip.generateAsync({ type: "nodebuffer" });
      })(),
    ]);

  return {
    posterPng: makeSamplePosterPng(),
    docx,
    pdf,
    pptx,
    assignmentXlsx,
    progressXlsx,
    signInXlsx,
    materialZip,
  };
}

function getSampleFiles(): Promise<SampleFiles> {
  if (!sampleFilesPromise) {
    sampleFilesPromise = buildSampleFiles().catch((error) => {
      sampleFilesPromise = null;
      throw error;
    });
  }
  return sampleFilesPromise;
}

async function uniqueSamplePeerName(base: string, suffix: string): Promise<string> {
  const [taken] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.name}) = lower(${base})`)
    .limit(1);
  if (!taken) return base;
  return `${base}·${suffix}`;
}

async function insertGroupAttachment(
  uploaderId: string,
  file: GeneratedFileLike,
  filename: string,
): Promise<string> {
  const [row] = await db
    .insert(dmAttachments)
    .values({
      uploaderId,
      filename,
      mimeType: file.mimeType,
      size: file.data.length,
      data: file.data,
      storageKey: null,
    })
    .returning({ id: dmAttachments.id });
  return row.id;
}

async function insertGroupMessage(input: {
  groupId: string;
  senderId: string;
  content: string;
  createdAt: Date;
  attachmentId?: string | null;
}): Promise<string> {
  const [row] = await db
    .insert(dmGroupMessages)
    .values({
      groupId: input.groupId,
      senderId: input.senderId,
      content: input.content,
      attachmentId: input.attachmentId ?? null,
      createdAt: input.createdAt,
    })
    .returning({ id: dmGroupMessages.id });
  return row.id;
}

type SampleConversationInput = {
  userId: string;
  title: string;
  category: string | null;
  contextProjectId: string | null;
  createdAt: Date;
  turns: Array<{
    user: string;
    assistant: string;
    at: Date;
    tags?: string[];
  }>;
};

async function insertSampleAssistantConversation(input: SampleConversationInput): Promise<string> {
  const lastTurn = input.turns[input.turns.length - 1];
  const lastMessageAt = new Date(lastTurn.at.getTime() + 60_000);
  const [conversation] = await db
    .insert(conversations)
    .values({
      kind: "personal",
      projectId: null,
      contextProjectId: input.contextProjectId,
      ownerId: input.userId,
      createdById: input.userId,
      title: input.title,
      category: input.category,
      createdAt: input.createdAt,
      lastMessageAt,
    })
    .returning({ id: conversations.id });

  for (const turn of input.turns) {
    const turnId = randomUUID();
    const assistantMessageId = randomUUID();
    await db.insert(messages).values([
      {
        id: randomUUID(),
        conversationId: conversation.id,
        role: "user",
        content: turn.user,
        turnId,
        createdAt: turn.at,
      },
      {
        id: assistantMessageId,
        conversationId: conversation.id,
        role: "assistant",
        content: turn.assistant,
        turnId,
        createdAt: new Date(turn.at.getTime() + 45_000),
      },
    ]);
    for (const tag of turn.tags ?? []) {
      await addMessageTag(input.userId, assistantMessageId, tag);
    }
  }
  return conversation.id;
}

/**
 * 把示例活动的部分时间分散到近 3 周，让欢迎页 15 周热力图出现 2–4 档渐进色块与连续活跃天数，
 * 而不是全部堆在今天。只调整示例数据的 created_at，不改业务字段与逻辑。
 */
async function spreadGuestSampleActivity(input: {
  userId: string;
  eventProjectId: string;
  readingProjectId: string;
}): Promise<void> {
  const { userId, eventProjectId, readingProjectId } = input;
  const now = new Date();
  const daysAgo = (days: number, extraMinutes = 0) =>
    new Date(now.getTime() - days * 86_400_000 - extraMinutes * 60_000);

  const sampleTasks = await db
    .select({ id: tasks.id, title: tasks.title })
    .from(tasks)
    .where(inArray(tasks.projectId, [eventProjectId, readingProjectId]));
  const taskIds = sampleTasks.map((t) => t.id);
  if (taskIds.length === 0) return;
  const idOf = (title: string) => sampleTasks.find((t) => t.title === title)?.id;
  const writingTaskId = idOf("撰写活动策划书");
  const surveyTaskId = idOf("调研同学需求");
  const posterTaskId = idOf("设计宣传海报");
  const venueTaskId = idOf("确认场地与物资");
  const pickBookTaskId = idOf("确定分享书目");
  const subtaskAId = idOf("收集往期活动资料");
  const pendingApprovalTaskId = idOf("布置活动现场签到台");

  // 任务附件：按来源任务分散到不同日期（每份 +2 分）
  const attachmentDays = new Map<string, number>([
    ["报名表单结构.json", 0],
    ["活动策划书.docx", 1],
    ["活动分工表.xlsx", 2],
    ["活动宣传海报.png", 3],
    ["活动宣传方案.pptx", 3],
    ["活动素材包.zip", 4],
    ["海报需求说明.txt", 5],
    ["活动场地平面图.pdf", 6],
    ["物资清单.txt", 18],
    ["活动策划书模板.md", 7],
    ["活动预算表.csv", 0],
    ["分享会流程.md", 7],
  ]);
  const attachmentRows = await db
    .select({ id: taskAttachments.id, filename: taskAttachments.filename })
    .from(taskAttachments)
    .where(inArray(taskAttachments.taskId, taskIds));
  for (const [index, row] of attachmentRows.entries()) {
    const day = attachmentDays.get(row.filename);
    if (day === undefined) continue;
    await db
      .update(taskAttachments)
      .set({ createdAt: daysAgo(day, index * 7) })
      .where(eq(taskAttachments.id, row.id));
  }

  // 任务动态：主任务完成、子任务完成与推进中状态
  const activityRows = await db
    .select({
      id: taskActivities.id,
      taskId: taskActivities.taskId,
      type: taskActivities.type,
      field: taskActivities.field,
      newValue: taskActivities.newValue,
    })
    .from(taskActivities)
    .where(and(eq(taskActivities.actorId, userId), inArray(taskActivities.taskId, taskIds)));
  for (const [index, row] of activityRows.entries()) {
    let day: number | null = null;
    if (row.taskId === pickBookTaskId && row.field === "状态" && row.newValue === "已完成") {
      day = 7;
    } else if (row.taskId === venueTaskId && row.field === "状态" && row.newValue === "已完成") {
      day = 7;
    } else if (
      writingTaskId &&
      row.taskId === writingTaskId &&
      row.type === "subtask_done"
    ) {
      day = 6;
    } else if (
      surveyTaskId &&
      row.taskId === surveyTaskId &&
      row.field === "状态" &&
      row.newValue === "进行中"
    ) {
      day = 10;
    } else if (
      pendingApprovalTaskId &&
      row.taskId === pendingApprovalTaskId &&
      row.field === "状态" &&
      row.newValue === "进行中"
    ) {
      day = 0;
    } else if (subtaskAId && row.taskId === subtaskAId && row.field === "状态") {
      day = 6;
    }
    if (day === null) continue;
    await db
      .update(taskActivities)
      .set({ createdAt: daysAgo(day, 5 + index * 3) })
      .where(eq(taskActivities.id, row.id));
  }

  // 任务/项目留言：与对应任务附件同一天，增强协作积分
  const commentRows = await db
    .select({ id: taskComments.id, taskId: taskComments.taskId })
    .from(taskComments)
    .where(and(eq(taskComments.authorId, userId), inArray(taskComments.taskId, taskIds)));
  const outlineTaskId = idOf("制作分享提纲");
  for (const row of commentRows) {
    let day: number | null = null;
    if (writingTaskId && row.taskId === writingTaskId) day = 6;
    else if (posterTaskId && row.taskId === posterTaskId) day = 2;
    else if (venueTaskId && row.taskId === venueTaskId) day = 5;
    else if (outlineTaskId && row.taskId === outlineTaskId) day = 8;
    if (day === null) continue;
    await db
      .update(taskComments)
      .set({ createdAt: daysAgo(day, 22) })
      .where(eq(taskComments.id, row.id));
  }
  const projectCommentRows = await db
    .select({ id: projectComments.id, projectId: projectComments.projectId })
    .from(projectComments)
    .where(
      and(
        eq(projectComments.authorId, userId),
        inArray(projectComments.projectId, [eventProjectId, readingProjectId]),
      ),
    );
  for (const row of projectCommentRows) {
    const day = row.projectId === eventProjectId ? 7 : 0;
    await db
      .update(projectComments)
      .set({ createdAt: daysAgo(day, day === 0 ? 0 : 31) })
      .where(eq(projectComments.id, row.id));
  }

  // 群聊里自己发的一条消息放到 3 天前；其余消息保持最近时间用于会话预览
  const ownGroupMessages = await db
    .select({ id: dmGroupMessages.id })
    .from(dmGroupMessages)
    .where(
      and(
        eq(dmGroupMessages.senderId, userId),
        sql`${dmGroupMessages.groupId} in (select id from dm_groups where owner_id = ${userId})`,
      ),
    )
    .orderBy(asc(dmGroupMessages.createdAt));
  const groupMessageDays = [3, 1];
  for (const [index, row] of ownGroupMessages.entries()) {
    const day = groupMessageDays[index] ?? 1;
    await db
      .update(dmGroupMessages)
      .set({ createdAt: daysAgo(day, index * 5) })
      .where(eq(dmGroupMessages.id, row.id));
  }
}

export type GuestSeedInput = {
  userId: string;
  teamId: string;
  eventProjectId: string;
  readingProjectId: string;
  today: string;
};

/**
 * 体验账号专属的扩展示例数据：
 * - 3 位同池示例成员（林夏 / 陈舟 / 周宁，仅属于当前体验账号，到期或清理时一并回收）
 * - 示例私信与示例群聊（含群文件、群消息与待拍板群聊提案）
 * - 幽灵卡片：盘古守望 / 外部 MCP / 群聊听诊三种来源的待审提案
 * - 团队资源占用（占用中 + 已结束）与资源审批申请
 * - 待办审批：任务完成申请 + 资源占用申请 + 对应系统消息
 * - 更丰富的资源库文件类型：Word / Excel / PPT / PDF / PNG / JSON / ZIP / Markdown
 * - 新增特性示例：个人技能、个人上下文、幽灵审阅令牌、个人/项目双作用域置顶、项目 Skill 文件
 */
export async function seedGuestExperienceSamples(input: GuestSeedInput): Promise<void> {
  const { userId, teamId, eventProjectId, readingProjectId, today } = input;

  const [guest] = await db
    .select({ name: users.name, guestExpiresAt: users.guestExpiresAt })
    .from(users)
    .where(eq(users.id, userId));
  if (!guest) return;
  const expiresAt = guest.guestExpiresAt ?? new Date(Date.now() + 5 * 60 * 60 * 1000);

  // ---------------------------------------------------------------- 示例成员
  const baseNames = ["示例成员·林夏", "示例成员·陈舟", "示例成员·周宁"];
  const sharedPasswordHash = await hashPassword(randomUUID() + randomUUID());
  const peers: { id: string; name: string }[] = [];
  for (let i = 0; i < baseNames.length; i++) {
    const name = await uniqueSamplePeerName(baseNames[i], `${userId.slice(0, 6)}${i}`);
    const [peer] = await db
      .insert(users)
      .values({
        email: `sample-${userId}-${i}@guest.local`,
        passwordHash: sharedPasswordHash,
        name,
        identity: "student",
        guestExpiresAt: expiresAt,
      })
      .returning({ id: users.id, name: users.name });
    peers.push(peer);
  }
  const [peerLin, peerChen, peerZhou] = peers;

  await db
    .insert(teamMembers)
    .values([
      {
        teamId,
        userId: peerLin.id,
        role: "student",
        canPinProjectTask: true,
      },
      {
        teamId,
        userId: peerChen.id,
        role: "student",
        canApproveResource: true,
      },
      {
        teamId,
        userId: peerZhou.id,
        role: "student",
        canApproveTaskDone: true,
      },
    ])
    .onConflictDoNothing();

  // ---------------------------------------------------------------- 示例任务（团队成员 / 审批 / 置顶）
  const eventTaskRows = await db
    .select()
    .from(tasks)
    .where(eq(tasks.projectId, eventProjectId));
  const eventTaskByTitle = new Map(eventTaskRows.map((t) => [t.title, t]));
  const writingTask = eventTaskByTitle.get("撰写活动策划书");
  const surveyTask = eventTaskByTitle.get("调研同学需求");
  const posterTask = eventTaskByTitle.get("设计宣传海报");
  const venueTask = eventTaskByTitle.get("确认场地与物资");

  const pendingApprovalTask = await createTask(userId, eventProjectId, {
    title: "布置活动现场签到台",
    description: "准备签到表、桌牌与指引物料，在活动开始前完成签到台布置。",
    assigneeId: peerLin.id,
    startDate: addDays(today, -2),
    dueDate: addDays(today, 2),
    priority: "medium",
    requireApproval: true,
  });
  await updateTask(userId, pendingApprovalTask.id, { status: "doing" });
  await requestTaskCompletion(peerLin.id, pendingApprovalTask.id);

  await createTask(userId, eventProjectId, {
    title: "整理活动报名名单",
    description: "汇总线上线下报名信息，核对联系方式与参与场次。",
    assigneeId: peerChen.id,
    startDate: today,
    dueDate: addDays(today, 5),
    priority: "medium",
    requireApproval: false,
  });

  await createTask(userId, eventProjectId, {
    title: "联系社团借用音响设备",
    description: "确认无线麦、音箱与转接线数量，并约定借用与归还时间。",
    assigneeId: peerZhou.id,
    startDate: today,
    dueDate: addDays(today, 4),
    priority: "low",
    requireApproval: false,
  });

  if (writingTask) await toggleProjectTaskPin(userId, writingTask.id, eventProjectId);
  const readingTaskRows = await db
    .select()
    .from(tasks)
    .where(eq(tasks.projectId, readingProjectId));
  const outlineTask = readingTaskRows.find((t) => t.title === "制作分享提纲");
  if (outlineTask) await togglePersonalTaskPin(userId, outlineTask.id);

  // 个人日程计划：让工作台「今日计划」与日程表有可直接查看的排期段
  if (writingTask) {
    await addTaskPlanSegment(userId, writingTask.id, eventProjectId, today, addDays(today, 2));
  }
  if (pendingApprovalTask) {
    await addTaskPlanSegment(
      userId,
      pendingApprovalTask.id,
      eventProjectId,
      today,
      addDays(today, 1),
    );
  }
  if (outlineTask) {
    await addTaskPlanSegment(userId, outlineTask.id, readingProjectId, addDays(today, 1), addDays(today, 3));
  }

  // ---------------------------------------------------------------- 更丰富的资源库文件类型
  const files = await getSampleFiles();
  if (writingTask) {
    await uploadAttachment(userId, writingTask.id, {
      filename: "活动策划书.docx",
      mimeType: files.docx.mimeType,
      data: files.docx.data,
    });
    await uploadAttachment(userId, writingTask.id, {
      filename: "活动分工表.xlsx",
      mimeType: files.assignmentXlsx.mimeType,
      data: files.assignmentXlsx.data,
    });
    await uploadAttachment(userId, writingTask.id, {
      filename: "报名表单结构.json",
      mimeType: "application/json; charset=utf-8",
      data: Buffer.from(
        JSON.stringify(
          {
            title: "校园活动报名表",
            fields: [
              { name: "name", label: "姓名", required: true },
              { name: "college", label: "学院", required: true },
              { name: "session", label: "参与场次", options: ["上午场", "下午场"] },
            ],
          },
          null,
          2,
        ),
        "utf8",
      ),
    });
  }
  if (posterTask) {
    await uploadAttachment(userId, posterTask.id, {
      filename: "活动宣传海报.png",
      mimeType: "image/png",
      data: files.posterPng,
    });
    await uploadAttachment(userId, posterTask.id, {
      filename: "活动宣传方案.pptx",
      mimeType: files.pptx.mimeType,
      data: files.pptx.data,
    });
    await uploadAttachment(userId, posterTask.id, {
      filename: "活动素材包.zip",
      mimeType: "application/zip",
      data: files.materialZip,
    });
  }
  if (venueTask) {
    await uploadAttachment(userId, venueTask.id, {
      filename: "活动场地平面图.pdf",
      mimeType: files.pdf.mimeType,
      data: files.pdf.data,
    });
  }

  // ---------------------------------------------------------------- 资源占用 + 待审批
  const now = new Date();
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
  await createResourceUsage(userId, teamId, {
    resourceName: "华为云 ModelArts · GPU-01",
    purpose: "活动推荐模型微调（示例占用中）",
    startTime: minutesAgo(90),
  });
  await createResourceUsage(peerChen.id, teamId, {
    resourceName: "3D 打印机 #2",
    purpose: "打印活动展架配件",
    startTime: minutesAgo(180),
  });
  await createResourceUsage(peerLin.id, teamId, {
    resourceName: "学生活动中心 201 投影仪",
    purpose: "活动彩排与设备联调",
    startTime: minutesAgo(300),
    endTime: minutesAgo(120),
  });
  await createResourceUsage(userId, teamId, {
    resourceName: "示波器 #1",
    purpose: "检查现场音响线路",
    startTime: minutesAgo(26 * 60),
    endTime: minutesAgo(24 * 60),
  });
  await requestResourceUsage(peerZhou.id, teamId, {
    resourceName: "Arduino 互动装置套件",
    purpose: "制作现场互动打卡装置",
    startTime: new Date(now.getTime() + 24 * 60 * 60 * 1000),
  });

  // ---------------------------------------------------------------- 示例私信
  const dm1 = await sendDm(peerLin.id, userId, {
    content: "你好！我把活动海报初稿发你确认一下，配色走清爽校园风，可以吗？",
    file: {
      filename: "活动海报初稿.png",
      mimeType: "image/png",
      data: files.posterPng,
    },
  });
  const dm2 = await sendDm(userId, peerLin.id, {
    content: "收到，我先看看。嘉宾邀请话术我也整理了一版，晚点发你。",
    file: {
      filename: "嘉宾邀请话术.md",
      mimeType: "text/markdown; charset=utf-8",
      data: Buffer.from(
        [
          "# 嘉宾邀请话术（示例）",
          "",
          "老师您好，我们计划举办校园活动分享会，想邀请您担任分享嘉宾。",
          "",
          "- 时间：活动当天 19:00–20:30",
          "- 地点：学生活动中心 201",
          "- 分享主题：如何把兴趣变成持续行动",
          "",
          "如您方便，我们会提前把流程与设备安排发给您。",
        ].join("\n"),
        "utf8",
      ),
    },
  });
  const dm3 = await sendDm(peerLin.id, userId, {
    content: "好的，另外报名进度统计表也发你，周四前麻烦确认一下名额。",
    file: {
      filename: "报名进度统计表.xlsx",
      mimeType: files.progressXlsx.mimeType,
      data: files.progressXlsx.data,
    },
  });
  await db
    .update(dmMessages)
    .set({ createdAt: minutesAgo(52), readAt: minutesAgo(45) })
    .where(eq(dmMessages.id, dm1.id));
  await db
    .update(dmMessages)
    .set({ createdAt: minutesAgo(44), readAt: minutesAgo(40) })
    .where(eq(dmMessages.id, dm2.id));
  await db
    .update(dmMessages)
    .set({ createdAt: minutesAgo(12), readAt: null })
    .where(eq(dmMessages.id, dm3.id));

  // ---------------------------------------------------------------- 示例群聊 + 群文件
  const group = await createGroup(userId, "校园活动策划讨论群", peers.map((p) => p.id));
  const groupAttachmentId = await insertGroupAttachment(peerChen.id, files.signInXlsx, "活动签到表.xlsx");

  await insertGroupMessage({
    groupId: group.id,
    senderId: peerLin.id,
    content: "大家好，校园活动策划这周进度同步一下：场地和物资都确认得差不多了，海报初稿也快好了。",
    createdAt: minutesAgo(55),
  });
  await insertGroupMessage({
    groupId: group.id,
    senderId: userId,
    content: "收到，我把活动策划书和预算表整理到任务附件了，大家有空帮忙看一下。",
    createdAt: minutesAgo(48),
  });
  const groupActionMessageId = await insertGroupMessage({
    groupId: group.id,
    senderId: peerZhou.id,
    content: "周四前把签到表和物资标签做好，交给林夏，可以吗？",
    createdAt: minutesAgo(35),
  });
  await insertGroupMessage({
    groupId: group.id,
    senderId: peerLin.id,
    content:
      "可以。另外统一约定一下：以后每次活动结束后都按「活动复盘清单」整理参与人数、现场照片和三条改进项，方便下次复用。",
    createdAt: minutesAgo(22),
  });
  await insertGroupMessage({
    groupId: group.id,
    senderId: peerChen.id,
    content: "我做了一版活动签到表和物资标签模板，已发群文件，大家可以直接下载或同步到资源库。",
    attachmentId: groupAttachmentId,
    createdAt: minutesAgo(10),
  });
  await insertGroupMessage({
    groupId: group.id,
    senderId: userId,
    content: "报名统计表已更新：线上报名 41 人，线下还有名额，大家继续帮忙转发～",
    createdAt: minutesAgo(6),
  });
  await db
    .update(dmGroupMembers)
    .set({ lastReadAt: minutesAgo(30) })
    .where(and(eq(dmGroupMembers.groupId, group.id), eq(dmGroupMembers.userId, userId)));

  await syncGroupFileToLibrary({
    actorId: userId,
    groupId: group.id,
    attachmentId: groupAttachmentId,
    target: { kind: "team", teamId },
    mode: "live",
  });
  await syncGroupFileToLibrary({
    actorId: userId,
    groupId: group.id,
    attachmentId: groupAttachmentId,
    target: { kind: "personal", userId },
    mode: "snapshot",
  });

  // ---------------------------------------------------------------- 新增特性示例：技能 / 上下文 / 令牌 / 项目 Skill / 助手文件
  await createSkill(
    userId,
    {
      name: "活动策划进度同步",
      description: "需要同步校园活动筹备进度、整理待办与风险时使用",
      instructions: [
        "1. 先按里程碑列出当前进度与已完成事项。",
        "2. 列出本周待办、负责人和最晚截止时间。",
        "3. 标出逾期或存在依赖阻塞的风险项，并给出下一步建议。",
        "4. 用简洁的中文分点输出，避免编造未提供的数据。",
      ].join("\n"),
    },
    { source: "manual" },
  );
  await createPersonalContext(userId, [
    {
      content:
        "我是示例体验账号，正在参与校园活动策划与读书分享会，偏好先看任务清单再安排日程。",
      visibility: "private",
    },
  ]);
  await createApiToken(userId, "示例令牌 · 幽灵审阅", {
    executionMode: "ghost_review",
    scopes: ["read", "task:write", "resource:write"],
  });
  await ensureProjectSkillFile(eventProjectId, userId);
  await ensureProjectSkillFile(readingProjectId, userId);
  await saveAgentFile(userId, {
    filename: "AI活动流程摘要.md",
    mimeType: "text/markdown; charset=utf-8",
    data: Buffer.from(
      [
        "# 活动流程 AI 摘要（示例）",
        "",
        "1. 开场签到与破冰（15 分钟）",
        "2. 主题分享《原子习惯》核心观点（20 分钟）",
        "3. 分组讨论与互动体验（20 分钟）",
        "4. 活动复盘与合影（10 分钟）",
        "",
        "> 这是助手生成的示例文件，会自动汇总到个人资源库「助手生成」文件夹。",
      ].join("\n"),
      "utf8",
    ),
  });
  await saveAgentFile(userId, {
    filename: "AI读书分享会提纲.md",
    mimeType: "text/markdown; charset=utf-8",
    data: Buffer.from(
      [
        "# 读书分享会提纲（示例）",
        "",
        "## 开场",
        "- 主持人介绍本期书目《原子习惯》与分享流程",
        "",
        "## 核心分享",
        "- 习惯回路：提示 → 渴求 → 反应 → 奖励",
        "- 把目标拆成可执行的小步骤",
        "",
        "## 互动讨论",
        "- 你最近想养成的一个习惯是什么？",
        "- 如何为它设计更简单的起点？",
        "",
        "> 这是助手生成的第二份示例文件，可在「生成文件」浮层中预览或下载。",
      ].join("\n"),
      "utf8",
    ),
  });
  if (posterTask) {
    await createTaskComment(
      userId,
      posterTask.id,
      "海报初稿已上传，主视觉采用清爽校园风；确认后即可用于公众号推文。",
    );
  }
  await createProjectComment(
    userId,
    readingProjectId,
    "读书分享会筹备留言：本周确认分享书目与领读人，下周完成分享提纲。",
  );
  if (venueTask) {
    await createTaskComment(
      userId,
      venueTask.id,
      "场地已预约，物资清单已核对，投影转接线已借到。",
    );
  }
  if (outlineTask) {
    await createTaskComment(
      userId,
      outlineTask.id,
      "分享提纲已按 60 分钟流程整理，附件可直接在线编辑。",
    );
  }

  // ---------------------------------------------------------------- 示例 AI 助手对话与标签
  const daysAgo = (days: number, extraMinutes = 0) =>
    new Date(now.getTime() - days * 86_400_000 - extraMinutes * 60_000);
  await insertSampleAssistantConversation({
    userId,
    title: "校园活动策划进度梳理",
    category: "策划",
    contextProjectId: eventProjectId,
    createdAt: daysAgo(1, 25),
    turns: [
      {
        user: "帮我梳理「校园活动策划」项目目前的进度、风险和下一步重点。",
        at: daysAgo(1, 25),
        assistant: [
          "已结合当前项目上下文整理：",
          "",
          "1. **已完成**：确认场地与物资、收集往期活动资料；活动策划书模板、预算表与分工表已上传到任务附件和资源库。",
          "2. **进行中 / 风险**：调研同学需求仍在进行中，已经逾期，建议尽快补充问卷催填与回收跟进。",
          "3. **待你拍板**：看板上有 4 条幽灵提案（盘古守望 / 外部 MCP / 群聊听诊），其中外部 Agent 建议调整海报优先级，可去项目看板逐条确认或忽略。",
          "4. **下一步**：推进撰写活动策划书，确认宣传海报排期后启动推文与报名。",
        ].join("\n"),
        tags: ["活动进度", "风险"],
      },
    ],
  });
  await insertSampleAssistantConversation({
    userId,
    title: "读书分享会流程建议",
    category: "学习",
    contextProjectId: readingProjectId,
    createdAt: daysAgo(4, 15),
    turns: [
      {
        user: "读书分享会需要准备哪些环节？帮我列一个提纲。",
        at: daysAgo(4, 15),
        assistant: [
          "可以参考这份 60 分钟分享会提纲：",
          "",
          "- **开场 5 分钟**：主持人介绍书目与流程。",
          "- **领读分享 20 分钟**：围绕《原子习惯》讲清习惯回路与核心观点。",
          "- **分组讨论 15 分钟**：结合自己的习惯拆解小步骤。",
          "- **互动体验 10 分钟**：每人写下本周最小行动。",
          "- **总结与合影 10 分钟**：收集团队反馈并合影。",
          "",
          "需要的话我可以把提纲整理成 Word 或 Markdown 文件。",
        ].join("\n"),
        tags: ["分享会"],
      },
    ],
  });
  await insertSampleAssistantConversation({
    userId,
    title: "新手体验小贴士",
    category: null,
    contextProjectId: null,
    createdAt: daysAgo(7, 10),
    turns: [
      {
        user: "这几个示例项目和功能我该从哪里开始体验？",
        at: daysAgo(7, 10),
        assistant: [
          "建议按这个顺序体验：",
          "",
          "1. **欢迎页**：近 15 周活跃热力图与右侧「今日聚焦 / 进行中项目」展示示例协作数据。",
          "2. **项目看板**：进入「校园活动策划」，查看幽灵卡片并用盾牌面板查看 6 维护栏，再采纳或忽略。",
          "3. **群聊与资源库**：到「校园活动策划讨论群」体验群文件同步、确认卡与右键转发；在资源库右键文件可复制/移动/查看属性。",
          "4. **AI 助手与 MCP**：在顶部对话标题打开历史浮层，按项目 / 分类 / 消息标签检索；AI 配置页可查看演示令牌与 MCP 工具。",
        ].join("\n"),
        tags: ["入门"],
      },
    ],
  });

  // ---------------------------------------------------------------- 幽灵卡片（待拍板提案）
  if (surveyTask && posterTask) {
    await submitProposal({
      actorId: userId,
      projectId: eventProjectId,
      groupId: group.id,
      source: "bot_watch",
      agentLabel: "华为云盘古守望 Bot",
      triggerEvent: "task.delayed",
      triggerTaskId: surveyTask.id,
      title: "「调研同学需求」已逾期，建议补充问卷催填与回收跟进子任务",
      reasoning:
        "检测到任务截止日已过且仍在进行中，建议拆出一个高优先级跟进子任务，避免阻塞「需求确认」里程碑。",
      panguAuditStatus: "approved",
      panguAuditNote: "盘古守望复核：任务确已逾期，建议尽快补充跟进子任务并明确负责人。",
      operations: [
        {
          kind: "create_subtask",
          parentTaskId: surveyTask.id,
          parentTaskTitle: "调研同学需求",
          title: "补充问卷催填清单并跟进回收",
          priority: "high",
          dueDate: addDays(today, 1),
          assigneeId: peerZhou.id,
          assigneeName: peerZhou.name,
        },
      ],
    });

    await submitProposal({
      actorId: userId,
      projectId: eventProjectId,
      groupId: group.id,
      source: "mcp_external",
      agentLabel: "Claude Code via MCP",
      triggerEvent: "mcp.task.update",
      triggerTaskId: posterTask.id,
      title: "外部 Agent 建议提高「设计宣传海报」优先级并提前截止",
      reasoning:
        "Claude Code 通过 MCP 幽灵审阅提交：海报是「宣传启动」里程碑的前置任务，建议提前启动制作并提高优先级。",
      panguAuditStatus: "flagged",
      panguAuditNote: "盘古监理官复核：截止日提前 2 天可能与海报评审排期冲突，请人工确认后再落库。",
      operations: [
        {
          kind: "update_task",
          taskId: posterTask.id,
          taskTitle: posterTask.title,
          before: {
            status: posterTask.status,
            dueDate: posterTask.dueDate,
            startDate: posterTask.startDate,
            assigneeName: guest.name,
            priority: posterTask.priority,
          },
          patch: {
            priority: "high",
            dueDate: addDays(today, 7),
          },
        },
      ],
    });

    await submitProposal({
      actorId: userId,
      projectId: eventProjectId,
      groupId: group.id,
      sourceMessageId: groupActionMessageId,
      source: "chat_ambient",
      agentLabel: "盘古群聊听诊 Bot",
      triggerEvent: "chat.action_detected",
      title: "捕捉到口头分工：周四前做好签到表与物资标签并交给林夏",
      reasoning:
        "从群聊消息中识别出明确交付物（签到表与物资标签）、责任人（林夏）与截止时间（周四前），已封装为待确认建任务幽灵提案。",
      panguAuditStatus: "approved",
      panguAuditNote: "已自动查重，当前看板无同名重复任务，可直接一键上看板。",
      operations: [
        {
          kind: "create_task",
          title: "设计并打印活动签到表与物资标签",
          description: "由群聊讨论自动提取：按活动人数准备签到表与分区物资标签，周四前完成。",
          status: "todo",
          priority: "medium",
          dueDate: addDays(today, 3),
          assigneeId: peerLin.id,
          assigneeName: peerLin.name,
        },
      ],
    });
  }

  await submitProposal({
    actorId: userId,
    projectId: eventProjectId,
    groupId: group.id,
    source: "chat_ambient",
    agentLabel: "盘古群聊听诊 Bot",
    triggerEvent: "chat.consensus_detected",
    title: "沉淀团队共识：「活动复盘清单」",
    reasoning:
      "识别到群聊已形成可复用的活动复盘规范，建议沉淀为个人技能，并同步归档到团队资源库「项目 Skill」文件。",
    panguAuditStatus: "approved",
    panguAuditNote: "已查重，无同名技能；批准后会创建个人技能并追加到项目 SKILL.md。",
    operations: [
      {
        kind: "create_skill_draft",
        name: "活动复盘清单",
        description: "活动结束后按参与人数、现场照片与三条改进项输出复盘时使用",
        instructions: [
          "1. 汇总活动参与人数与签到记录。",
          "2. 收集 3–6 张现场照片并注明对应环节。",
          "3. 列出本次做得好的 2 点和需要改进的 3 点。",
          "4. 给出下次活动的明确行动项与负责人。",
          "5. 将复盘结果补充到活动复盘任务描述或附件中。",
        ].join("\n"),
      },
    ],
  });

  // ---------------------------------------------------------------- 资源库汇总
  await syncTeamLibrary(userId, teamId, { force: true });
  await syncPersonalLibrary(userId, { force: true });

  // 将示例活动时间分散到近 3 周，供欢迎页热力图展示渐进色块
  await spreadGuestSampleActivity({ userId, eventProjectId, readingProjectId });
}

/** 仅测试/维护用：清理模块级文件缓存（避免测试间相互影响） */
export function __resetGuestSampleFileCacheForTests(): void {
  sampleFilesPromise = null;
}

/** 示例成员账户的邮箱匹配模式（与 guest-cleanup / convertGuestToFormal 共用口径） */
export function samplePeerEmailPattern(userId: string): string {
  return `sample-${userId}-%@guest.local`;
}

/** 判断邮箱是否属于某个体验账号的示例成员（用于排除在定时过期清理之外） */
export function isSamplePeerEmail(email: string): boolean {
  return /^sample-[0-9a-f-]{36}-\d+@guest\.local$/i.test(email);
}

/** 查询某体验账号关联的示例成员（转换正式账号 / 清理时需要处理） */
export async function listSamplePeerIds(userId: string): Promise<string[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(like(users.email, samplePeerEmailPattern(userId)), sql`${users.guestExpiresAt} is not null`));
  return rows.map((r) => r.id);
}
