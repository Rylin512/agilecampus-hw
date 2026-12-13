import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyApiToken, verifyApiTokenWithPolicy, type ApiTokenPolicy } from "./api-token";
import { AppError, ForbiddenError } from "./errors";

function bearerToken(req: Request): string | null {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

// 从 Authorization: Bearer <token> 提取并校验，得 userId | null。
// 外部写入的认证入口——不信任输入，缺失/畸形/伪造一律 null。
// 旧接口：只认身份。/api/agent/* 的各 REST 路由沿用，不受令牌治理策略影响。
export async function authenticateBearer(req: Request): Promise<string | null> {
  const token = bearerToken(req);
  return token ? verifyApiToken(token) : null;
}

// 同上，但连令牌的治理策略（执行模式 + 权限域）一起返回，供 MCP 网关做分流。
export async function authenticateBearerWithPolicy(
  req: Request,
): Promise<ApiTokenPolicy | null> {
  const token = bearerToken(req);
  return token ? verifyApiTokenWithPolicy(token) : null;
}

export function unauthorized() {
  return NextResponse.json({ error: "令牌无效或缺失" }, { status: 401 });
}

// 业务错误 → HTTP 状态。ForbiddenError 须先于 AppError 判（前者是后者子类）。
export function mapAgentError(e: unknown, tag: string) {
  if (e instanceof ForbiddenError) return NextResponse.json({ error: "没有权限" }, { status: 403 });
  if (e instanceof z.ZodError) return NextResponse.json({ error: "请求格式无效" }, { status: 400 });
  if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: 400 });
  console.error(tag, e);
  return NextResponse.json({ error: "服务器错误，请重试" }, { status: 500 });
}
