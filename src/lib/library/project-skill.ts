import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { generateText } from "ai";
import { db } from "@/db";
import {
  aiProposals,
  documents,
  libraryFolders,
  libraryItems,
  librarySourceLinks,
  libraryVersions,
  projects,
  tasks,
  teams,
} from "@/db/schema";
import { deleteBlob, readBlob, saveBlobFromBuffer } from "@/lib/blob-store";
import { acquireLock, releaseLock } from "@/lib/documents/locks";
import { getModel } from "@/lib/agent/model";
import { AppError, DocumentLockError, ForbiddenError } from "@/lib/errors";
import { getProjectForUser } from "@/lib/project";
import type { ProposalOperation } from "@/lib/proposals/types";
import { ensureLibrary, getDefaultFolderId } from "./folders";
import { DEFAULT_FOLDER_NAMES, type LibraryItemRow, type LibraryRow } from "./types";
import {
  appendLibraryVersion,
  findItemByName,
  pruneLibraryItemVersions,
  putVersionByName,
} from "./versions";

export const PROJECT_SKILL_SOURCE_TYPE = "project_skill";
export const PROJECT_SKILL_FOLDER_NAME = DEFAULT_FOLDER_NAMES.team.skill ?? "项目 Skill";
const SKILL_MIME = "text/markdown; charset=utf-8";
const WRITE_ROLES = new Set(["admin", "student"]);

function conflictError(message: string): AppError {
  return Object.assign(new AppError(message), { code: "SKILL_VERSION_CONFLICT" });
}

function isoDate(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/** 清洗文件名片段，剔除跨平台非法路径字符并收敛空白 */
export function sanitizeSkillSegment(raw: string): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "");
  return cleaned || "未命名";
}

/** 生成标准项目 Skill 文件名：`<团队名>-<项目名>-SKILL.md`（≤180 字） */
export function buildProjectSkillFilename(teamName: string, projectName: string): string {
  const suffix = "-SKILL.md";
  const maxBody = 180 - suffix.length;
  const t = sanitizeSkillSegment(teamName);
  const p = sanitizeSkillSegment(projectName);
  const combined = `${t}-${p}`;
  if (combined.length <= maxBody) return `${combined}${suffix}`;
  const half = Math.floor((maxBody - 1) / 2);
  return `${t.slice(0, half)}-${p.slice(0, maxBody - 1 - Math.min(t.length, half))}${suffix}`;
}

function yamlEscape(value: string): string {
  return JSON.stringify(value.replace(/\r?\n/g, " ").trim());
}

/** 生成标准项目 Skill 骨架 Markdown（含 YAML Frontmatter 与 4 个标准章节） */
export function buildProjectSkillSkeleton(input: {
  teamName: string;
  projectName: string;
  projectId: string;
  date?: string;
}): string {
  const today = input.date ?? isoDate();
  return [
    "---",
    `name: ${yamlEscape(`${input.projectName} 项目规范与共识`)}`,
    `team: ${yamlEscape(input.teamName)}`,
    `project: ${yamlEscape(input.projectName)}`,
    `project_id: ${yamlEscape(input.projectId)}`,
    `updated_at: ${yamlEscape(today)}`,
    "---",
    "",
    `# ${input.projectName} · 项目 Skill`,
    "",
    "> 本文档由 AgileCampus 自动维护，记录团队在项目协作中沉淀的工程规范、排坑经验与协作共识；支持在线编辑、历史版本回退与 AI 归纳精简。",
    "",
    "## 项目规范",
    "",
    "<!-- 编码约定、接口契约、目录结构、提交与部署规范 -->",
    "",
    "## 排坑记录",
    "",
    "<!-- 高频报错关键词、根因定位、已验证修复命令与阈值 -->",
    "",
    "## 协作共识",
    "",
    "<!-- 分工口径、评审流程、群聊确认的团队默认约定 -->",
    "",
    "## 沉淀记录",
    "",
    "<!-- 群聊批准的 Skill 草稿将按时间顺序自动追加于此；点击「AI 归纳精简」可去重整理至上方核心章节 -->",
    "",
  ].join("\n");
}

function splitFrontmatter(markdown: string): { frontmatter: string | null; body: string } {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized);
  if (!match) return { frontmatter: null, body: normalized };
  return {
    frontmatter: match[1],
    body: normalized.slice(match[0].length),
  };
}

function upsertFrontmatterFields(
  markdown: string,
  meta: {
    teamName: string;
    projectName: string;
    projectId: string;
    updatedAt?: string;
    distilledAt?: string;
  },
): string {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const today = meta.updatedAt ?? isoDate();
  const lines = frontmatter
    ? frontmatter.split("\n").filter((l) => l.trim().length > 0)
    : [
        `name: ${yamlEscape(`${meta.projectName} 项目规范与共识`)}`,
        `team: ${yamlEscape(meta.teamName)}`,
        `project: ${yamlEscape(meta.projectName)}`,
        `project_id: ${yamlEscape(meta.projectId)}`,
      ];

  const setField = (key: string, value: string) => {
    const idx = lines.findIndex((l) => l.startsWith(`${key}:`));
    const entry = `${key}: ${yamlEscape(value)}`;
    if (idx >= 0) lines[idx] = entry;
    else lines.push(entry);
  };

  setField("team", meta.teamName);
  setField("project", meta.projectName);
  setField("project_id", meta.projectId);
  setField("updated_at", today);
  if (meta.distilledAt) setField("distilled_at", meta.distilledAt);

  const trimmedBody = body.replace(/^\n+/, "");
  return `---\n${lines.join("\n")}\n---\n\n${trimmedBody.endsWith("\n") ? trimmedBody : `${trimmedBody}\n`}`;
}

/** 确定性 Markdown 分节追加：把群聊批准的 Skill 草稿追加到「## 沉淀记录」节尾 */
export function appendSkillSectionToMarkdown(
  currentMarkdown: string,
  entry: {
    teamName: string;
    projectName: string;
    projectId: string;
    proposalId: string;
    name: string;
    description: string;
    instructions: string;
    date?: string;
  },
): string {
  const today = entry.date ?? isoDate();
  const updated = upsertFrontmatterFields(currentMarkdown, {
    teamName: entry.teamName,
    projectName: entry.projectName,
    projectId: entry.projectId,
    updatedAt: today,
  });

  const block = [
    `### ${entry.name.trim()}`,
    "",
    `- **触发场景**：${entry.description.trim()}`,
    `- **沉淀时间**：${today}`,
    `- **来源提案**：\`proposal:${entry.proposalId}\``,
    "",
    entry.instructions.replace(/\r\n?/g, "\n").trim(),
    "",
  ].join("\n");

  const headingRe = /^##\s+沉淀记录\s*$/m;
  if (!headingRe.test(updated)) {
    return `${updated.trimEnd()}\n\n## 沉淀记录\n\n${block}`;
  }

  const match = headingRe.exec(updated)!;
  const afterHeadingIdx = match.index + match[0].length;
  const rest = updated.slice(afterHeadingIdx);
  const nextSectionMatch = /\n##\s+/.exec(rest);
  if (!nextSectionMatch) {
    return `${updated.trimEnd()}\n\n${block}`;
  }

  const insertPos = afterHeadingIdx + nextSectionMatch.index;
  const before = updated.slice(0, insertPos).trimEnd();
  const after = updated.slice(insertPos).replace(/^\n+/, "");
  return `${before}\n\n${block}\n${after}`;
}

async function loadProjectWithTeam(projectId: string) {
  const [row] = await db
    .select({
      projectId: projects.id,
      projectName: projects.name,
      teamId: projects.teamId,
      teamName: teams.name,
    })
    .from(projects)
    .innerJoin(teams, eq(projects.teamId, teams.id))
    .where(eq(projects.id, projectId));
  return row ?? null;
}

async function findBoundProjectSkillItem(
  libraryId: string,
  projectId: string,
): Promise<LibraryItemRow | null> {
  const [row] = await db
    .select({ item: libraryItems })
    .from(librarySourceLinks)
    .innerJoin(libraryItems, eq(librarySourceLinks.itemId, libraryItems.id))
    .where(
      and(
        eq(librarySourceLinks.libraryId, libraryId),
        eq(librarySourceLinks.sourceType, PROJECT_SKILL_SOURCE_TYPE),
        eq(librarySourceLinks.sourceId, projectId),
      ),
    );
  return row?.item ?? null;
}

export type EnsuredProjectSkillFile = {
  library: LibraryRow;
  folderId: string;
  item: LibraryItemRow;
  teamName: string;
  projectName: string;
  created: boolean;
};

/**
 * 幂等确保项目在团队资源库「项目 Skill」系统夹内存在标准 SKILL.md 并绑定 source_links。
 * 查找优先级：source_links(project_skill, projectId) → 同名文件 → 自动创建骨架 v1。
 */
export async function ensureProjectSkillFile(
  projectId: string,
  actorId: string | null,
): Promise<EnsuredProjectSkillFile> {
  const meta = await loadProjectWithTeam(projectId);
  if (!meta) throw new AppError("项目不存在");

  const library = await ensureLibrary({ kind: "team", teamId: meta.teamId });
  const folderId = await getDefaultFolderId(library, "skill");

  const bound = await findBoundProjectSkillItem(library.id, projectId);
  if (bound) {
    return {
      library,
      folderId: bound.folderId ?? folderId,
      item: bound,
      teamName: meta.teamName,
      projectName: meta.projectName,
      created: false,
    };
  }

  const filename = buildProjectSkillFilename(meta.teamName, meta.projectName);
  const existingByName = await findItemByName(db, library.id, folderId, filename);
  if (existingByName) {
    await db
      .insert(librarySourceLinks)
      .values({
        libraryId: library.id,
        itemId: existingByName.id,
        sourceType: PROJECT_SKILL_SOURCE_TYPE,
        sourceId: projectId,
        mode: "snapshot",
        origin: "ai",
        createdById: actorId,
      })
      .onConflictDoNothing();
    return {
      library,
      folderId,
      item: existingByName,
      teamName: meta.teamName,
      projectName: meta.projectName,
      created: false,
    };
  }

  const skeleton = buildProjectSkillSkeleton({
    teamName: meta.teamName,
    projectName: meta.projectName,
    projectId,
  });
  const blob = await saveBlobFromBuffer(Buffer.from(skeleton, "utf8"));
  try {
    const res = await db.transaction(async (tx) => {
      const put = await putVersionByName(tx, {
        library,
        folderId,
        filename,
        mimeType: SKILL_MIME,
        storageKey: blob.storageKey,
        size: blob.size,
        note: "initial",
        origin: "ai",
        createdById: actorId,
        operationType: "skill_initialized",
        operationNote: "自动初始化项目 Skill 骨架",
      });
      await tx
        .insert(librarySourceLinks)
        .values({
          libraryId: library.id,
          itemId: put.itemId,
          sourceType: PROJECT_SKILL_SOURCE_TYPE,
          sourceId: projectId,
          mode: "snapshot",
          origin: "ai",
          createdById: actorId,
        })
        .onConflictDoNothing();
      const [item] = await tx
        .select()
        .from(libraryItems)
        .where(eq(libraryItems.id, put.itemId));
      if (!item) throw new AppError("初始化项目 Skill 文件失败");
      return { item, created: put.created };
    });

    return {
      library,
      folderId,
      item: res.item,
      teamName: meta.teamName,
      projectName: meta.projectName,
      created: res.created,
    };
  } catch (e) {
    await deleteBlob(blob.storageKey).catch(() => {});
    throw e;
  }
}

export type SkillFileWriteRecord = {
  itemId: string;
  rollbackToVersion: number;
  appendedVersion: number;
};

/** 群聊批准 create_skill_draft 时双写到团队资源库对应项目 SKILL.md（带 sourceKey 幂等） */
export async function appendSkillToProjectFile(input: {
  projectId: string;
  actorId: string;
  proposalId: string;
  opIndex: number;
  name: string;
  description: string;
  instructions: string;
}): Promise<SkillFileWriteRecord> {
  const ensured = await ensureProjectSkillFile(input.projectId, input.actorId);
  const sourceKey = `proposal:${input.proposalId}:${input.opIndex}`;

  const [existingVersion] = await db
    .select({ version: libraryVersions.version })
    .from(libraryVersions)
    .where(
      and(
        eq(libraryVersions.itemId, ensured.item.id),
        eq(libraryVersions.sourceKey, sourceKey),
      ),
    );
  if (existingVersion) {
    return {
      itemId: ensured.item.id,
      rollbackToVersion: Math.max(1, existingVersion.version - 1),
      appendedVersion: existingVersion.version,
    };
  }

  const currentText = (await readBlob(ensured.item.currentStorageKey)).toString("utf8");
  const nextText = appendSkillSectionToMarkdown(currentText, {
    teamName: ensured.teamName,
    projectName: ensured.projectName,
    projectId: input.projectId,
    proposalId: input.proposalId,
    name: input.name,
    description: input.description,
    instructions: input.instructions,
  });

  const blob = await saveBlobFromBuffer(Buffer.from(nextText, "utf8"));
  try {
    const res = await db.transaction(async (tx) => {
      const [latest] = await tx
        .select({ currentVersion: libraryItems.currentVersion })
        .from(libraryItems)
        .where(eq(libraryItems.id, ensured.item.id))
        .for("update");
      const rollbackToVersion = latest?.currentVersion ?? ensured.item.currentVersion;
      const { version } = await appendLibraryVersion(tx, ensured.item.id, {
        storageKey: blob.storageKey,
        size: blob.size,
        mimeType: SKILL_MIME,
        note: "skill_append",
        origin: "ai",
        createdById: input.actorId,
        sourceKey,
        operationType: "skill_appended",
        operationNote: `群聊沉淀：${input.name}`,
      });
      return { rollbackToVersion, appendedVersion: version };
    });
    void pruneLibraryItemVersions(ensured.item.id).catch(() => {});
    return { itemId: ensured.item.id, ...res };
  } catch (e) {
    await deleteBlob(blob.storageKey).catch(() => {});
    throw e;
  }
}

/** 提案 30s 限时回滚：以追加新版本方式安全恢复到前置版本，保留完整审计链并释放 sourceKey 供再次采纳 */
export async function rollbackProjectSkillFile(input: {
  actorId: string;
  itemId: string;
  rollbackToVersion: number;
  appendedVersion?: number;
}): Promise<void> {
  const [target] = await db
    .select()
    .from(libraryVersions)
    .where(
      and(
        eq(libraryVersions.itemId, input.itemId),
        eq(libraryVersions.version, input.rollbackToVersion),
      ),
    );
  if (!target) return;

  await db.transaction(async (tx) => {
    if (input.appendedVersion !== undefined) {
      const [appended] = await tx
        .select({ id: libraryVersions.id, sourceKey: libraryVersions.sourceKey })
        .from(libraryVersions)
        .where(
          and(
            eq(libraryVersions.itemId, input.itemId),
            eq(libraryVersions.version, input.appendedVersion),
          ),
        );
      if (appended?.sourceKey) {
        await tx
          .update(libraryVersions)
          .set({ sourceKey: `${appended.sourceKey}:rolled_back:${Date.now()}` })
          .where(eq(libraryVersions.id, appended.id));
      }
    }

    await appendLibraryVersion(tx, input.itemId, {
      storageKey: target.storageKey,
      size: target.size,
      mimeType: target.mimeType,
      filename: target.filename,
      editorState: target.editorState,
      note: "restore",
      origin: "ai",
      createdById: input.actorId,
      operationType: "skill_rollback",
      operationNote: `提案回滚至 v${input.rollbackToVersion}`,
    });
  });
}

/** 批量解析项目的归档目标展示文案（零 N+1），供群聊提案卡片展示 */
export async function resolveSkillArchiveTargets(
  projectIds: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (projectIds.length === 0) return out;

  const [projRows, boundRows] = await Promise.all([
    db
      .select({
        projectId: projects.id,
        projectName: projects.name,
        teamName: teams.name,
      })
      .from(projects)
      .innerJoin(teams, eq(projects.teamId, teams.id))
      .where(inArray(projects.id, projectIds)),
    db
      .select({
        projectId: librarySourceLinks.sourceId,
        filename: libraryItems.filename,
        folderName: libraryFolders.name,
      })
      .from(librarySourceLinks)
      .innerJoin(libraryItems, eq(librarySourceLinks.itemId, libraryItems.id))
      .leftJoin(libraryFolders, eq(libraryItems.folderId, libraryFolders.id))
      .where(
        and(
          eq(librarySourceLinks.sourceType, PROJECT_SKILL_SOURCE_TYPE),
          inArray(librarySourceLinks.sourceId, projectIds),
        ),
      ),
  ]);

  const boundMap = new Map(boundRows.map((r) => [r.projectId, r]));
  for (const row of projRows) {
    const bound = boundMap.get(row.projectId);
    if (bound) {
      const folder = bound.folderName || PROJECT_SKILL_FOLDER_NAME;
      out.set(row.projectId, `${folder} / ${bound.filename}`);
    } else {
      const filename = buildProjectSkillFilename(row.teamName, row.projectName);
      out.set(row.projectId, `${PROJECT_SKILL_FOLDER_NAME} / ${filename}`);
    }
  }
  return out;
}

// ------------------------------------------------------------------ AI 归纳精简

export type ProjectSkillSnapshot = {
  projectId: string;
  teamId: string;
  teamName: string;
  projectName: string;
  canEdit: boolean;
  itemId: string | null;
  folderId: string | null;
  filename: string;
  currentVersion: number;
  content: string;
  committedSkillDraftCount: number;
  completedTaskCount: number;
};

async function collectProjectSkillDrafts(projectId: string) {
  const rows = await db
    .select({
      id: aiProposals.id,
      title: aiProposals.title,
      operationsJson: aiProposals.operationsJson,
      createdAt: aiProposals.createdAt,
    })
    .from(aiProposals)
    .where(and(eq(aiProposals.projectId, projectId), eq(aiProposals.status, "committed")))
    .orderBy(desc(aiProposals.createdAt))
    .limit(30);

  const drafts: Array<{
    proposalId: string;
    name: string;
    description: string;
    instructions: string;
    date: string;
  }> = [];

  for (const row of rows) {
    const ops = (Array.isArray(row.operationsJson) ? row.operationsJson : []) as ProposalOperation[];
    for (const op of ops) {
      if (op.kind === "create_skill_draft") {
        drafts.push({
          proposalId: row.id,
          name: op.name,
          description: op.description,
          instructions: op.instructions,
          date: isoDate(row.createdAt),
        });
      }
    }
  }
  return drafts;
}

async function collectCompletedTasks(projectId: string, limit = 15) {
  const rows = await db
    .select({
      id: tasks.id,
      title: tasks.title,
      description: tasks.description,
      completionNote: tasks.completionNote,
      updatedAt: tasks.updatedAt,
    })
    .from(tasks)
    .where(
      and(
        eq(tasks.projectId, projectId),
        eq(tasks.status, "done"),
        or(isNotNull(tasks.completionNote), isNotNull(tasks.description)),
      ),
    )
    .orderBy(desc(tasks.updatedAt))
    .limit(limit);

  return rows
    .map((r) => ({
      title: r.title.trim(),
      completionNote: r.completionNote?.trim() ?? "",
      description: r.description?.trim() ?? "",
      date: isoDate(r.updatedAt),
    }))
    .filter((r) => r.completionNote.length > 0 || r.description.length > 0);
}

/** 读取项目 Skill 快照（写角色自动补建老项目；teacher 只读不写盘） */
export async function getProjectSkillSnapshot(
  actorId: string,
  projectId: string,
): Promise<ProjectSkillSnapshot> {
  const access = await getProjectForUser(actorId, projectId);
  if (!access) throw new ForbiddenError("你没有该项目的访问权限");
  const canEdit = WRITE_ROLES.has(access.role);

  const [meta, drafts, completedTasks] = await Promise.all([
    loadProjectWithTeam(projectId),
    collectProjectSkillDrafts(projectId),
    collectCompletedTasks(projectId, 15),
  ]);
  if (!meta) throw new AppError("项目不存在");

  if (canEdit) {
    const ensured = await ensureProjectSkillFile(projectId, actorId);
    const content = (await readBlob(ensured.item.currentStorageKey)).toString("utf8");
    return {
      projectId,
      teamId: meta.teamId,
      teamName: meta.teamName,
      projectName: meta.projectName,
      canEdit: true,
      itemId: ensured.item.id,
      folderId: ensured.folderId,
      filename: ensured.item.filename,
      currentVersion: ensured.item.currentVersion,
      content,
      committedSkillDraftCount: drafts.length,
      completedTaskCount: completedTasks.length,
    };
  }

  // teacher 只读：若已存在文件则读当前内容，否则仅在内存中展示标准骨架，不触碰磁盘
  const [library] = await db
    .select()
    .from(libraryItems)
    .innerJoin(librarySourceLinks, eq(librarySourceLinks.itemId, libraryItems.id))
    .where(
      and(
        eq(librarySourceLinks.sourceType, PROJECT_SKILL_SOURCE_TYPE),
        eq(librarySourceLinks.sourceId, projectId),
      ),
    );
  if (library) {
    const content = (await readBlob(library.library_items.currentStorageKey)).toString("utf8");
    return {
      projectId,
      teamId: meta.teamId,
      teamName: meta.teamName,
      projectName: meta.projectName,
      canEdit: false,
      itemId: library.library_items.id,
      folderId: library.library_items.folderId,
      filename: library.library_items.filename,
      currentVersion: library.library_items.currentVersion,
      content,
      committedSkillDraftCount: drafts.length,
      completedTaskCount: completedTasks.length,
    };
  }

  return {
    projectId,
    teamId: meta.teamId,
    teamName: meta.teamName,
    projectName: meta.projectName,
    canEdit: false,
    itemId: null,
    folderId: null,
    filename: buildProjectSkillFilename(meta.teamName, meta.projectName),
    currentVersion: 0,
    content: buildProjectSkillSkeleton({
      teamName: meta.teamName,
      projectName: meta.projectName,
      projectId,
    }),
    committedSkillDraftCount: drafts.length,
    completedTaskCount: completedTasks.length,
  };
}

/** 项目 SKILL.md 直出上限（字节）：超过则不返回残缺正文，改走 Bearer 下载 */
export const PROJECT_SKILL_TEXT_MAX_BYTES = 512 * 1024;

export type ProjectSkillAgentRead =
  | { found: false; projectId: string; filename: string }
  | {
      found: true;
      oversize: false;
      projectId: string;
      itemId: string;
      filename: string;
      currentVersion: number;
      size: number;
      content: string;
    }
  | {
      found: true;
      oversize: true;
      projectId: string;
      itemId: string;
      filename: string;
      currentVersion: number;
      size: number;
      downloadPath: string;
    };

/** 批量查询哪些项目已经建立了绑定的 SKILL.md（resources/list 只列真实存在的资源） */
export async function listProjectIdsWithSkillFile(
  projectIds: readonly string[],
): Promise<Set<string>> {
  const ids = [...new Set(projectIds.map((id) => id.toLowerCase()))];
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ sourceId: librarySourceLinks.sourceId })
    .from(librarySourceLinks)
    .where(
      and(
        eq(librarySourceLinks.sourceType, PROJECT_SKILL_SOURCE_TYPE),
        inArray(librarySourceLinks.sourceId, ids),
      ),
    );
  return new Set(rows.map((r) => r.sourceId.toLowerCase()));
}

/**
 * 只读读取项目 SKILL.md（供 MCP 外部客户端）：项目成员校验后按 sourceLink 找已存在的文件，
 * 绝不自动补建（ensureProjectSkillFile 会写盘，只读工具不能带副作用）；超上限不截断、只回下载路径。
 */
export async function readProjectSkillFileForAgent(
  actorId: string,
  projectId: string,
): Promise<ProjectSkillAgentRead> {
  const pid = projectId.toLowerCase();
  const access = await getProjectForUser(actorId, pid);
  if (!access) throw new ForbiddenError("你没有该项目的访问权限");

  const [row] = await db
    .select({ item: libraryItems })
    .from(libraryItems)
    .innerJoin(librarySourceLinks, eq(librarySourceLinks.itemId, libraryItems.id))
    .where(
      and(
        eq(librarySourceLinks.sourceType, PROJECT_SKILL_SOURCE_TYPE),
        eq(librarySourceLinks.sourceId, pid),
      ),
    );
  if (!row) {
    const meta = await loadProjectWithTeam(pid);
    return {
      found: false,
      projectId: pid,
      filename: meta ? buildProjectSkillFilename(meta.teamName, meta.projectName) : "SKILL.md",
    };
  }

  const item = row.item;
  if (item.size > PROJECT_SKILL_TEXT_MAX_BYTES) {
    return {
      found: true,
      oversize: true,
      projectId: pid,
      itemId: item.id,
      filename: item.filename,
      currentVersion: item.currentVersion,
      size: item.size,
      downloadPath: `/api/agent/library/items/${item.id}/content`,
    };
  }
  const content = (await readBlob(item.currentStorageKey)).toString("utf8");
  return {
    found: true,
    oversize: false,
    projectId: pid,
    itemId: item.id,
    filename: item.filename,
    currentVersion: item.currentVersion,
    size: item.size,
    content,
  };
}

function extractInlineCodeTokens(markdown: string): string[] {
  const seen = new Set<string>();
  const re = /`([^`\n]{2,80})`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    const token = m[1].trim();
    if (!token || token.startsWith("proposal:")) continue;
    seen.add(token);
  }
  return [...seen];
}

function parseDistillJson(rawText: string): { summary: string; markdown: string } | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  const candidate = (fenced?.[1] ?? rawText).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1)) as {
        summary?: unknown;
        markdown?: unknown;
      };
      if (typeof parsed.markdown === "string" && parsed.markdown.trim().length > 0) {
        return {
          summary:
            typeof parsed.summary === "string" && parsed.summary.trim()
              ? parsed.summary.trim().slice(0, 300)
              : "已完成去重消歧与章节归类整理。",
          markdown: parsed.markdown.trim(),
        };
      }
    } catch {
      // fall through
    }
  }
  return null;
}

export type DistillPreviewResult = {
  itemId: string;
  filename: string;
  baseVersion: number;
  originalContent: string;
  distilledContent: string;
  summary: string;
  warnings: string[];
  stats: {
    originalChars: number;
    distilledChars: number;
    originalLines: number;
    distilledLines: number;
    sourceProposalCount: number;
    sourceTaskCount: number;
  };
};

/** 第一阶段：只读聚合上下文并调用华为云盘古生成精简对比草稿（不落库） */
export async function previewDistillProjectSkill(
  actorId: string,
  projectId: string,
  opts: { includeCompletedTasks?: boolean } = {},
): Promise<DistillPreviewResult> {
  const access = await getProjectForUser(actorId, projectId);
  if (!access) throw new ForbiddenError("你没有该项目的访问权限");
  if (!WRITE_ROLES.has(access.role)) {
    throw new ForbiddenError("当前角色仅支持只读预览，无法执行 AI 归纳精简");
  }
  if (!process.env.HUAWEI_MAAS_API_KEY?.trim()) {
    throw new AppError("尚未配置华为云盘古接口（HUAWEI_MAAS_API_KEY），暂无法执行 AI 归纳精简");
  }

  const includeTasks = opts.includeCompletedTasks !== false;
  const ensured = await ensureProjectSkillFile(projectId, actorId);
  const [originalBuf, drafts, completedTasks] = await Promise.all([
    readBlob(ensured.item.currentStorageKey),
    collectProjectSkillDrafts(projectId),
    includeTasks ? collectCompletedTasks(projectId, 15) : Promise.resolve([]),
  ]);
  const originalContent = originalBuf.toString("utf8");

  const draftSection = drafts.length
    ? drafts
        .map(
          (d, i) =>
            `${i + 1}. [${d.date}] ${d.name}\n   - 触发场景：${d.description}\n   - 详细步骤：${d.instructions.slice(0, 1200)}`,
        )
        .join("\n")
    : "（无新增已批准草稿）";

  const taskSection = completedTasks.length
    ? completedTasks
        .map(
          (t, i) =>
            `${i + 1}. [${t.date}] ${t.title}` +
            (t.completionNote ? `\n   - 完成说明：${t.completionNote.slice(0, 400)}` : "") +
            (t.description ? `\n   - 任务描述：${t.description.slice(0, 260)}` : ""),
        )
        .join("\n")
    : "（未纳入已完成任务摘要）";

  const prompt = [
    "你是 AgileCampus 的华为云盘古项目知识架构师，负责将团队的零散项目沉淀归纳精简为高质量、可直接复用的项目 SKILL.md。",
    "",
    "【严格红线】",
    "1. 严禁泛化丢失任何具体技术细节：原文中出现的所有具体命令、文件路径、端口、环境变量名、数值阈值、报错关键词必须原样保留（建议用反引号包裹）。",
    "2. 严禁编造原文与项目素材中没有出现过的规则、命令或结论。",
    "3. 去重消歧：合并重复条目；若新旧口径冲突，以日期更新的为准。",
    "4. 结构规整：使用固定四级主章节 `## 项目规范`、`## 排坑记录`、`## 协作共识`、`## 沉淀记录`（已归并进前三章的内容不再在「沉淀记录」重复堆砌；无内容的章节保留占位注释）。",
    "5. 严禁使用任何彩色 Emoji。",
    "",
    "【输出格式】",
    '仅输出严格 JSON：{"summary":"不超过150字的中文整理摘要（说明合并了什么、精简了多少重复项）","markdown":"整理后的完整 Markdown 正文（以 `# 项目名 · 项目 Skill` 开头，可省略 YAML frontmatter，服务端会自动保留并刷新元数据）"}',
    "",
    `项目：${ensured.teamName} / ${ensured.projectName}`,
    "",
    "=== 当前 SKILL.md 全文 ===",
    originalContent.slice(0, 24_000),
    "",
    "=== 本项目已批准沉淀的 Skill 草稿 ===",
    draftSection.slice(0, 12_000),
    "",
    "=== 最近已完成任务摘要 ===",
    taskSection.slice(0, 8_000),
  ].join("\n");

  const result = await generateText({
    model: getModel(),
    temperature: 0.1,
    prompt,
  });

  const parsed = parseDistillJson(result.text);
  if (!parsed) {
    throw new AppError("盘古模型未返回可解析的归纳结果，请稍后重试");
  }

  const today = isoDate();
  const distilledContent = upsertFrontmatterFields(parsed.markdown, {
    teamName: ensured.teamName,
    projectName: ensured.projectName,
    projectId,
    updatedAt: today,
    distilledAt: today,
  });

  const warnings: string[] = [];
  const originalTokens = extractInlineCodeTokens(originalContent);
  const droppedTokens = originalTokens.filter((tok) => !distilledContent.includes(tok));
  if (droppedTokens.length > 0) {
    warnings.push(
      `检测到 ${droppedTokens.length} 个原文行内代码/命令片段未出现在精简版中（如 ${droppedTokens
        .slice(0, 4)
        .map((t) => `\`${t}\``)
        .join("、")}），请确认是否为去重删减。`,
    );
  }

  return {
    itemId: ensured.item.id,
    filename: ensured.item.filename,
    baseVersion: ensured.item.currentVersion,
    originalContent,
    distilledContent,
    summary: parsed.summary,
    warnings,
    stats: {
      originalChars: originalContent.length,
      distilledChars: distilledContent.length,
      originalLines: originalContent.split("\n").length,
      distilledLines: distilledContent.split("\n").length,
      sourceProposalCount: drafts.length,
      sourceTaskCount: completedTasks.length,
    },
  };
}

export type DistillApplyResult = {
  itemId: string;
  filename: string;
  version: number;
  previousVersion: number;
};

/** 第二阶段：人工确认后落库（含乐观版本锁 + 在线文档编辑锁校验，生成新历史版本） */
export async function applyDistilledProjectSkill(
  actorId: string,
  projectId: string,
  input: {
    itemId: string;
    baseVersion: number;
    content: string;
    summary?: string;
  },
): Promise<DistillApplyResult> {
  const access = await getProjectForUser(actorId, projectId);
  if (!access) throw new ForbiddenError("你没有该项目的访问权限");
  if (!WRITE_ROLES.has(access.role)) {
    throw new ForbiddenError("当前角色没有写入项目 Skill 的权限");
  }

  const content = input.content.replace(/\r\n?/g, "\n").trim();
  if (!content) throw new AppError("归纳内容不能为空");
  const normalizedContent = `${content}\n`;

  // 确认 itemId 确实归属于该项目的 project_skill 绑定
  const [link] = await db
    .select({ itemId: librarySourceLinks.itemId })
    .from(librarySourceLinks)
    .where(
      and(
        eq(librarySourceLinks.itemId, input.itemId),
        eq(librarySourceLinks.sourceType, PROJECT_SKILL_SOURCE_TYPE),
        eq(librarySourceLinks.sourceId, projectId),
      ),
    );
  if (!link) throw new AppError("目标文件不是该项目的 Skill 资产");

  // 若已有在线文档编辑行且处于单人模式，先抢编辑锁防止覆写正在编辑中的内容
  const [doc] = await db
    .select({ id: documents.id, collaborationEnabled: documents.collaborationEnabled })
    .from(documents)
    .where(and(eq(documents.sourceType, "library_item"), eq(documents.sourceId, input.itemId)));

  const sessionId = `skill-distill-${randomUUID()}`;
  let lockedDocId: string | null = null;
  if (doc && !doc.collaborationEnabled) {
    const acquired = await acquireLock(doc.id, actorId, sessionId);
    if (!acquired) {
      throw new DocumentLockError("有人正在在线编辑该 Skill 文件，暂时无法覆盖保存", "held");
    }
    lockedDocId = doc.id;
  }

  const blob = await saveBlobFromBuffer(Buffer.from(normalizedContent, "utf8"));
  try {
    const res = await db.transaction(async (tx) => {
      const [item] = await tx
        .select()
        .from(libraryItems)
        .where(eq(libraryItems.id, input.itemId))
        .for("update");
      if (!item) throw new AppError("项目 Skill 文件已被删除");
      if (item.currentVersion !== input.baseVersion) {
        throw conflictError(
          `文件在归纳期间已被更新（当前 v${item.currentVersion}，对比基线 v${input.baseVersion}），请重新生成归纳对比`,
        );
      }

      const noteText = input.summary?.trim()
        ? `AI 归纳精简：${input.summary.trim().slice(0, 120)}`
        : `AI 归纳精简（自 v${input.baseVersion}）`;

      const { version } = await appendLibraryVersion(tx, item.id, {
        storageKey: blob.storageKey,
        size: blob.size,
        mimeType: SKILL_MIME,
        note: "ai_distill",
        origin: "ai",
        createdById: actorId,
        operationType: "skill_distilled",
        operationNote: noteText,
      });

      return {
        itemId: item.id,
        filename: item.filename,
        version,
        previousVersion: input.baseVersion,
      };
    });

    void pruneLibraryItemVersions(input.itemId).catch(() => {});
    return res;
  } catch (e) {
    await deleteBlob(blob.storageKey).catch(() => {});
    throw e;
  } finally {
    if (lockedDocId) {
      await releaseLock(lockedDocId, actorId, sessionId).catch(() => {});
    }
  }
}
