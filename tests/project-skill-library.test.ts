import { describe, it, expect, beforeEach, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { libraryItems, libraryOperations, skills } from "@/db/schema";
import { readBlob } from "@/lib/blob-store";
import { updateProject } from "@/lib/project";
import { listLibraryContents } from "@/lib/library/folders";
import { renameLibraryItem } from "@/lib/library/versions";
import {
  applyDistilledProjectSkill,
  buildProjectSkillFilename,
  ensureProjectSkillFile,
  getProjectSkillSnapshot,
  previewDistillProjectSkill,
  readProjectSkillFileForAgent,
} from "@/lib/library/project-skill";
import { uploadToLibrary } from "@/lib/library/upload";
import { decideProposal, submitProposal } from "@/lib/proposals/service";
import { computeLineDiff } from "@/lib/text-diff";
import { resetDb } from "./helpers";
import { makeDocScene, setupTempUploadDir, teardownTempUploadDir } from "./documents-helpers";

beforeAll(setupTempUploadDir);
afterAll(teardownTempUploadDir);
beforeEach(resetDb);

describe("项目 Skill 资产化与群聊双写联动", () => {
  it("幂等初始化标准骨架，并在项目/文件改名后仍稳定复用不分裂", async () => {
    const s = await makeDocScene();

    const first = await ensureProjectSkillFile(s.project.id, s.owner.id);
    expect(first.created).toBe(true);
    expect(first.item.filename).toBe(buildProjectSkillFilename(s.team.name, s.project.name));
    expect(first.item.currentVersion).toBe(1);

    const text = (await readBlob(first.item.currentStorageKey)).toString("utf8");
    expect(text).toContain("## 项目规范");
    expect(text).toContain("## 排坑记录");
    expect(text).toContain("## 协作共识");
    expect(text).toContain("## 沉淀记录");

    // 幂等再调不重复建文件
    const second = await ensureProjectSkillFile(s.project.id, s.owner.id);
    expect(second.created).toBe(false);
    expect(second.item.id).toBe(first.item.id);

    // 项目改名 + 手动重命名文件后，依然通过 source_links 定位到同一条目
    await updateProject(s.owner.id, s.project.id, { name: "改名后的项目" });
    await renameLibraryItem(s.owner.id, first.item.id, "自定义名称-SKILL.md");

    const third = await ensureProjectSkillFile(s.project.id, s.owner.id);
    expect(third.created).toBe(false);
    expect(third.item.id).toBe(first.item.id);
    expect(third.item.filename).toBe("自定义名称-SKILL.md");

    // 团队资源库列表透出 skillProjectId
    const view = await listLibraryContents(
      s.owner.id,
      { kind: "team", teamId: s.team.id },
      first.folderId,
    );
    expect(view.items).toHaveLength(1);
    expect(view.items[0].skillProjectId).toBe(s.project.id);
  });

  it("群聊批准 create_skill_draft 双写 skills 与 SKILL.md，且支持 30 秒原子回滚", async () => {
    const s = await makeDocScene();

    const proposal = await submitProposal({
      actorId: s.student.id,
      projectId: s.project.id,
      source: "chat_ambient",
      agentLabel: "盘古群聊听诊 Bot",
      triggerEvent: "chat.consensus_detected",
      title: "沉淀数据库迁移规范",
      reasoning: "群聊达成一致：统一用 npm run db:push 同步开发库",
      operations: [
        {
          kind: "create_skill_draft",
          name: "数据库开发迁移规范",
          description: "本地更新 Drizzle schema 时使用",
          instructions: "1. 先启动 PostgreSQL 容器。\n2. 执行 `npm run db:push` 同步表结构。",
        },
      ],
    });

    expect(proposal.skillArchiveTarget).toContain("项目 Skill / ");
    expect(proposal.skillArchiveTarget).toContain("-SKILL.md");

    // 批准落库：双写 skills 表 + 项目 SKILL.md v2
    const committed = await decideProposal(s.student.id, proposal.id, {
      action: "commit",
      channel: "group_chat",
    });
    expect(committed.proposal.status).toBe("committed");

    const mySkills = await db.select().from(skills).where(eq(skills.userId, s.student.id));
    expect(mySkills).toHaveLength(1);
    expect(mySkills[0].name).toBe("数据库开发迁移规范");

    const ensured = await ensureProjectSkillFile(s.project.id, s.student.id);
    expect(ensured.item.currentVersion).toBe(2);
    const v2Text = (await readBlob(ensured.item.currentStorageKey)).toString("utf8");
    expect(v2Text).toContain("### 数据库开发迁移规范");
    expect(v2Text).toContain("`npm run db:push`");

    // 限时回滚：删除 skills 行 + SKILL.md 恢复到 v1 骨架（以 v3 留痕）+ 原提案复位为 pending
    const rolled = await decideProposal(s.student.id, proposal.id, {
      action: "rollback",
      channel: "group_chat",
    });
    expect(rolled.proposal.status).toBe("pending");

    const skillsAfter = await db.select().from(skills).where(eq(skills.userId, s.student.id));
    expect(skillsAfter).toHaveLength(0);

    const [itemAfter] = await db
      .select()
      .from(libraryItems)
      .where(eq(libraryItems.id, ensured.item.id));
    expect(itemAfter.currentVersion).toBe(3);
    const v3Text = (await readBlob(itemAfter.currentStorageKey)).toString("utf8");
    expect(v3Text).not.toContain("### 数据库开发迁移规范");

    const ops = await db
      .select()
      .from(libraryOperations)
      .where(eq(libraryOperations.itemId, ensured.item.id));
    expect(ops.map((o) => o.type)).toContain("skill_appended");
    expect(ops.map((o) => o.type)).toContain("skill_rollback");

    // 复位后再次采纳：sourceKey 已释放，应重新写入 SKILL.md v4 而不被防重跳过
    const recommitted = await decideProposal(s.student.id, proposal.id, {
      action: "commit",
      channel: "group_chat",
    });
    expect(recommitted.proposal.status).toBe("committed");
    const [itemRecommitted] = await db
      .select()
      .from(libraryItems)
      .where(eq(libraryItems.id, ensured.item.id));
    expect(itemRecommitted.currentVersion).toBe(4);
    const v4Text = (await readBlob(itemRecommitted.currentStorageKey)).toString("utf8");
    expect(v4Text).toContain("### 数据库开发迁移规范");
  });

  it("蒸馏保存受乐观版本锁保护，且 teacher 角色严格只读", async () => {
    const s = await makeDocScene();

    // teacher 在尚未建文件时只读预览，不落库不写盘
    const teacherSnap = await getProjectSkillSnapshot(s.teacher.id, s.project.id);
    expect(teacherSnap.canEdit).toBe(false);
    expect(teacherSnap.itemId).toBeNull();
    expect(teacherSnap.content).toContain("## 项目规范");

    await expect(
      previewDistillProjectSkill(s.teacher.id, s.project.id),
    ).rejects.toThrow("只读");

    // student 初始化并保存 v2
    const ensured = await ensureProjectSkillFile(s.project.id, s.student.id);
    const saved = await applyDistilledProjectSkill(s.student.id, s.project.id, {
      itemId: ensured.item.id,
      baseVersion: 1,
      content: "---\nname: \"test\"\n---\n\n# 精简版\n\n- 保留 `npm run test` 命令\n",
      summary: "合并 2 条重复规范",
    });
    expect(saved.version).toBe(2);
    expect(saved.previousVersion).toBe(1);

    // 携带过期 baseVersion=1 再次保存应被乐观锁拦截
    await expect(
      applyDistilledProjectSkill(s.student.id, s.project.id, {
        itemId: ensured.item.id,
        baseVersion: 1,
        content: "# 过期覆写",
      }),
    ).rejects.toThrow("已被更新");

    // teacher 尝试保存被拒
    await expect(
      applyDistilledProjectSkill(s.teacher.id, s.project.id, {
        itemId: ensured.item.id,
        baseVersion: 2,
        content: "# 越权写入",
      }),
    ).rejects.toThrow("权限");
  });

  it("行级 Diff 算法准确标注新增、删除与未变更行", () => {
    const diff = computeLineDiff("a\nb\nc", "a\nb2\nc\nd");
    expect(diff.added).toBe(2);
    expect(diff.removed).toBe(1);
    expect(diff.unchanged).toBe(2);
  });
});

describe("readProjectSkillFileForAgent（MCP 只读查找）", () => {
  function streamOf(text: string) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    });
  }

  it("无文件时 found:false 且不自动建文件；非项目成员拒绝", async () => {
    const s = await makeDocScene();

    const miss = await readProjectSkillFileForAgent(s.owner.id, s.project.id);
    expect(miss).toMatchObject({ found: false, projectId: s.project.id });
    if (miss.found) throw new Error("unreachable");
    expect(miss.filename).toBe(buildProjectSkillFilename(s.team.name, s.project.name));

    // 纯只读查找没有预建文件：之后的 ensure 仍是首次创建
    const ensured = await ensureProjectSkillFile(s.project.id, s.owner.id);
    expect(ensured.created).toBe(true);

    await expect(readProjectSkillFileForAgent(s.outsider.id, s.project.id)).rejects.toThrow(
      "没有该项目的访问权限",
    );
  });

  it("有文件返回全文；大版本超限时只回下载路径、不截断正文", async () => {
    const s = await makeDocScene();
    const ensured = await ensureProjectSkillFile(s.project.id, s.owner.id);

    const hit = await readProjectSkillFileForAgent(s.student.id, s.project.id);
    expect(hit).toMatchObject({ found: true, oversize: false, itemId: ensured.item.id });
    if (!hit.found || hit.oversize) throw new Error("unreachable");
    expect(hit.content).toContain("## 项目规范");

    await uploadToLibrary(
      s.owner.id,
      { kind: "team", teamId: s.team.id },
      {
        folderId: ensured.folderId,
        filename: ensured.item.filename,
        mimeType: "text/markdown",
        stream: streamOf("s".repeat(600 * 1024)),
      },
    );
    const big = await readProjectSkillFileForAgent(s.owner.id, s.project.id);
    expect(big).toMatchObject({
      found: true,
      oversize: true,
      itemId: ensured.item.id,
      downloadPath: `/api/agent/library/items/${ensured.item.id}/content`,
    });
    expect("content" in big).toBe(false);
  });
});
