import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { AppError, DocumentLockError, ForbiddenError } from "@/lib/errors";
import {
  applyDistilledProjectSkill,
  getProjectSkillSnapshot,
  previewDistillProjectSkill,
} from "@/lib/library/project-skill";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ projectId: string }> };

const bodySchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("preview"),
    includeCompletedTasks: z.boolean().optional(),
  }),
  z.object({
    mode: z.literal("apply"),
    itemId: z.uuid(),
    baseVersion: z.number().int().min(1),
    content: z.string().min(1, "精简内容不能为空").max(200_000, "精简内容过长"),
    summary: z.string().max(300).optional(),
  }),
]);

function mapError(error: unknown) {
  if (error instanceof ForbiddenError) {
    return NextResponse.json({ error: error.message || "没有权限" }, { status: 403 });
  }
  if (error instanceof DocumentLockError) {
    return NextResponse.json({ error: error.message }, { status: 423 });
  }
  if (error instanceof AppError) {
    const code = (error as AppError & { code?: string }).code;
    const status = code === "SKILL_VERSION_CONFLICT" ? 409 : 400;
    return NextResponse.json({ error: error.message, code }, { status });
  }
  console.error("[project skill distill]", error);
  return NextResponse.json({ error: "服务器开小差了，请稍后重试" }, { status: 500 });
}

/** GET /api/projects/[projectId]/skill/distill：读取项目 SKILL.md 当前快照与权限 */
export async function GET(_req: Request, ctx: Ctx) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  const { projectId } = await ctx.params;
  if (!z.uuid().safeParse(projectId).success) {
    return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  }

  try {
    const snapshot = await getProjectSkillSnapshot(session.user.id, projectId);
    return NextResponse.json(snapshot);
  } catch (e) {
    return mapError(e);
  }
}

/**
 * POST /api/projects/[projectId]/skill/distill
 * - mode: "preview" -> 聚合 SKILL.md + 已批准 Skill 提案 + 可选已完成任务摘要，调用盘古生成 Diff 预览（不落库）
 * - mode: "apply"   -> 校验乐观版本锁 + 在线编辑锁后落库为新历史版本
 */
export async function POST(req: Request, ctx: Ctx) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  const { projectId } = await ctx.params;
  if (!z.uuid().safeParse(projectId).success) {
    return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "参数无效" }, { status: 400 });
  }

  try {
    if (parsed.data.mode === "preview") {
      const preview = await previewDistillProjectSkill(session.user.id, projectId, {
        includeCompletedTasks: parsed.data.includeCompletedTasks,
      });
      return NextResponse.json({ mode: "preview", ...preview });
    }

    const applied = await applyDistilledProjectSkill(session.user.id, projectId, {
      itemId: parsed.data.itemId,
      baseVersion: parsed.data.baseVersion,
      content: parsed.data.content,
      summary: parsed.data.summary,
    });
    return NextResponse.json({ mode: "apply", ...applied });
  } catch (e) {
    return mapError(e);
  }
}
