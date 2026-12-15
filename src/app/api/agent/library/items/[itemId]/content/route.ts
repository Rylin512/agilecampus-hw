import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateBearerWithPolicy, unauthorized } from "@/lib/agent-auth";
import { attachmentFileResponse } from "@/lib/file-response";
import { AppError, ForbiddenError } from "@/lib/errors";
import { getLibraryFileRef } from "@/lib/library/content";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ itemId: string }> };

/** GET /api/agent/library/items/[itemId]/content?version=N：Bearer 下载资源库文件（需 read 权限域） */
export async function GET(req: Request, ctx: Ctx) {
  const policy = await authenticateBearerWithPolicy(req);
  if (!policy) return unauthorized();
  if (!policy.scopes.includes("read"))
    return NextResponse.json({ error: "令牌缺少读取权限域（read）" }, { status: 403 });

  const { itemId } = await ctx.params;
  if (!z.uuid().safeParse(itemId).success) {
    return NextResponse.json({ error: "文件不存在" }, { status: 404 });
  }

  const raw = new URL(req.url).searchParams.get("version");
  const version = raw ? Number(raw) : undefined;
  if (version !== undefined && (!Number.isInteger(version) || version < 1)) {
    return NextResponse.json({ error: "版本号不正确" }, { status: 400 });
  }

  try {
    const ref = await getLibraryFileRef(policy.userId, itemId, version);
    const res = attachmentFileResponse({
      filename: ref.filename,
      mimeType: ref.mimeType,
      size: ref.size,
      storageKey: ref.storageKey,
    });
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("X-Library-Version", String(ref.version));
    return res;
  } catch (e) {
    // 无权访问与不存在回同一句：不向外部令牌泄露文件是否存在
    if (e instanceof ForbiddenError)
      return NextResponse.json({ error: "文件不存在" }, { status: 404 });
    if (e instanceof AppError)
      return NextResponse.json({ error: "版本不存在" }, { status: 404 });
    throw e;
  }
}
