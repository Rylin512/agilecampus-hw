import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, users } from "@/db/schema";
import { AppError } from "./errors";
import {
  DEFAULT_TOKEN_SCOPES,
  TOKEN_SCOPES,
  type TokenExecutionMode,
  type TokenScope,
} from "./proposals/types";

const TOKEN_PREFIX = "ac_";
const TOKEN_EXECUTION_MODES: readonly TokenExecutionMode[] = ["ghost_review", "direct"];

/** 创建或调整令牌时传入的治理策略；两项都可选 */
export type TokenPolicyInput = {
  executionMode?: TokenExecutionMode;
  scopes?: readonly TokenScope[];
};

/** 生效中的令牌 + 治理策略：MCP 网关每次调用都带着它做权限域校验与「直写 / 转提案」分流 */
export type ApiTokenPolicy = {
  tokenId: string;
  userId: string;
  /** 令牌名称：提案上的来源名取它（「<令牌名称> via MCP」） */
  tokenName: string;
  executionMode: TokenExecutionMode;
  scopes: TokenScope[];
};

// 高熵随机 token：256 bit，base64url 无填充。前缀便于识别与快速否决伪造。
function generateRawToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

// 高熵 token 用 sha256（快、可建唯一索引供 O(1) 查验）；不同于低熵密码需慢哈希 bcrypt。
function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function isTokenScope(value: unknown): value is TokenScope {
  return typeof value === "string" && (TOKEN_SCOPES as readonly string[]).includes(value);
}

// 权限域去重并按 TOKEN_SCOPES 的固定顺序排列：库里存的与界面展示的都是这个序，便于比对
export function normalizeTokenScopes(raw: readonly unknown[]): TokenScope[] {
  const picked = new Set(raw.filter(isTokenScope));
  return TOKEN_SCOPES.filter((scope) => picked.has(scope));
}

// 来自表单 / 请求体的权限域：出现未知值或一个都没选，整次拒绝而不是悄悄丢弃
function parseScopesOrThrow(raw: readonly unknown[]): TokenScope[] {
  for (const value of raw) {
    if (!isTokenScope(value)) throw new AppError("权限域无效");
  }
  const scopes = normalizeTokenScopes(raw);
  if (scopes.length === 0) throw new AppError("至少选择一个权限域");
  return scopes;
}

export function parseTokenExecutionMode(raw: unknown): TokenExecutionMode {
  if (raw === "ghost_review" || raw === "direct") return raw;
  throw new AppError("执行模式无效");
}

// 读库里存的 scopes：存量行或手工改库可能带未知值，只认白名单
function readStoredScopes(raw: unknown): TokenScope[] {
  return Array.isArray(raw) ? normalizeTokenScopes(raw) : [];
}

function readStoredMode(raw: string): TokenExecutionMode {
  return raw === "direct" ? "direct" : "ghost_review";
}

// 生成新令牌。明文只此一次返回，库中仅存 hash。
// 治理策略缺省：幽灵审阅 + 默认权限域（不含 destructive）——新令牌默认只能「先提案、人拍板」。
export async function createApiToken(userId: string, name: string, policy: TokenPolicyInput = {}) {
  const trimmed = name.trim();
  if (!trimmed) throw new AppError("令牌名称不能为空");

  const executionMode = policy.executionMode ?? "ghost_review";
  const scopes = policy.scopes ? parseScopesOrThrow(policy.scopes) : [...DEFAULT_TOKEN_SCOPES];

  const raw = generateRawToken();
  const [row] = await db
    .insert(apiTokens)
    .values({
      userId,
      name: trimmed,
      tokenHash: hashToken(raw),
      executionMode,
      scopes,
    })
    .returning({
      id: apiTokens.id,
      name: apiTokens.name,
      createdAt: apiTokens.createdAt,
      executionMode: apiTokens.executionMode,
      scopes: apiTokens.scopes,
    });

  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    token: raw,
    executionMode: readStoredMode(row.executionMode),
    scopes: readStoredScopes(row.scopes),
  };
}

// 按明文查生效中的令牌并刷新 lastUsedAt；伪造 / 畸形 / 已撤销一律 null。
// 外部写入的认证入口——不信任输入。
async function lookupApiToken(rawToken: string): Promise<ApiTokenPolicy | null> {
  if (!rawToken || !rawToken.startsWith(TOKEN_PREFIX)) return null;

  const [row] = await db
    .select({
      id: apiTokens.id,
      userId: apiTokens.userId,
      name: apiTokens.name,
      revokedAt: apiTokens.revokedAt,
      executionMode: apiTokens.executionMode,
      scopes: apiTokens.scopes,
      guestExpiresAt: users.guestExpiresAt,
    })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(eq(apiTokens.tokenHash, hashToken(rawToken)));
  if (!row || row.revokedAt) return null;
  // 体验账号到期后令牌立即失效（数据随后由定时清理删除）
  if (row.guestExpiresAt && row.guestExpiresAt.getTime() <= Date.now()) return null;

  await db.update(apiTokens).set({ lastUsedAt: sql`now()` }).where(eq(apiTokens.id, row.id));
  return {
    tokenId: row.id,
    userId: row.userId,
    tokenName: row.name,
    executionMode: readStoredMode(row.executionMode),
    scopes: readStoredScopes(row.scopes),
  };
}

// 校验明文 token，命中未撤销者返回 userId 并刷新 lastUsedAt；否则 null。
// 旧接口，/api/agent/* 的各 REST 路由沿用：只认身份，不附加治理策略。
export async function verifyApiToken(rawToken: string): Promise<string | null> {
  const policy = await lookupApiToken(rawToken);
  return policy?.userId ?? null;
}

// 同上，但连治理策略（执行模式 + 权限域）一起返回，供 MCP 网关使用。
export async function verifyApiTokenWithPolicy(rawToken: string): Promise<ApiTokenPolicy | null> {
  return lookupApiToken(rawToken);
}

// 列举本人令牌（含已撤销，供 UI 标注状态）与各自的治理策略；绝不含明文或 hash。
export async function listApiTokens(userId: string) {
  const rows = await db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
      revokedAt: apiTokens.revokedAt,
      executionMode: apiTokens.executionMode,
      scopes: apiTokens.scopes,
    })
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.createdAt));

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    executionMode: readStoredMode(row.executionMode),
    scopes: readStoredScopes(row.scopes),
  }));
}

// 改本人某条**生效中**令牌的治理策略（执行模式 / 权限域）。
// 已撤销的令牌没有调整的意义；越权、不存在、已撤销一律拒。
export async function updateApiTokenPolicy(
  userId: string,
  id: string,
  policy: TokenPolicyInput,
) {
  if (policy.executionMode !== undefined && !TOKEN_EXECUTION_MODES.includes(policy.executionMode)) {
    throw new AppError("执行模式无效");
  }
  const scopes = policy.scopes === undefined ? undefined : parseScopesOrThrow(policy.scopes);

  const [updated] = await db
    .update(apiTokens)
    .set({
      ...(policy.executionMode !== undefined && { executionMode: policy.executionMode }),
      ...(scopes && { scopes }),
    })
    .where(
      and(
        eq(apiTokens.id, id),
        eq(apiTokens.userId, userId),
        isNull(apiTokens.revokedAt),
      ),
    )
    .returning({
      id: apiTokens.id,
      executionMode: apiTokens.executionMode,
      scopes: apiTokens.scopes,
    });
  if (!updated) throw new AppError("令牌不存在或已撤销");
  return {
    id: updated.id,
    executionMode: readStoredMode(updated.executionMode),
    scopes: readStoredScopes(updated.scopes),
  };
}

// 撤销本人某令牌（软删：置 revokedAt）。越权（他人令牌）或已撤销/不存在一律拒。
export async function revokeApiToken(userId: string, id: string) {
  const [updated] = await db
    .update(apiTokens)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        eq(apiTokens.id, id),
        eq(apiTokens.userId, userId),
        isNull(apiTokens.revokedAt),
      ),
    )
    .returning({ id: apiTokens.id });
  if (!updated) throw new AppError("令牌不存在或已撤销");
}

// 物理删除本人某条**已撤销**令牌。撤销后记录已无凭据价值，用户可彻底清掉；
// 未撤销的必须先撤销，避免误删仍在使用的令牌（越权/不存在/未撤销一律拒）。
export async function deleteApiToken(userId: string, id: string) {
  const [deleted] = await db
    .delete(apiTokens)
    .where(
      and(
        eq(apiTokens.id, id),
        eq(apiTokens.userId, userId),
        isNotNull(apiTokens.revokedAt),
      ),
    )
    .returning({ id: apiTokens.id });
  if (!deleted) throw new AppError("令牌不存在、未撤销或无权删除");
}
