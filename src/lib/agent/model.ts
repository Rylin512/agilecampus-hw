import { APICallError, LoadSettingError, NoSuchModelError } from "@ai-sdk/provider";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import { AppError } from "@/lib/errors";

/**
 * 模型解析与自动回退。
 *
 * 两套 API 都留在 env 里：
 * - 主：华为云 MaaS（盘古），`HUAWEI_MAAS_*`
 * - 备：DeepSeek，`DEEPSEEK_*`（OpenAI 兼容接口）
 *
 * 规则：
 * 1. 首选谁看 `AI_MODEL_PROVIDER`（`pangu` | `deepseek`，缺省 `pangu`）；
 * 2. 首选 provider 没配 API Key → 直接用另一个；
 * 3. 首选调用出错且**属于可回退故障**（网络、超时、401/403/404/408/429、5xx、模型不存在）
 *    → 记一条 warn 日志，换另一个 provider 重试这一次调用；
 * 4. 参数不合法、schema 校验失败这类错误**不回退**——换模型也一样错，重试只让人多等。
 *
 * 只回退一次，不做链式重试：两个都失败就把原始错误抛出去，调用方按现有逻辑处理。
 */

const DEFAULT_PANGU_MODEL = "openpangu-2.1-pro";
const DEFAULT_DEEPSEEK_MODEL = "deepseek-v4-flash";
const DEFAULT_PANGU_BASE_URL = "https://api.modelarts-maas.com/openai/v1";
const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com/v1";

export type ModelProviderId = "pangu" | "deepseek";

export type ProviderConfig = {
  id: ModelProviderId;
  /** 日志与提示词里用的可读名 */
  label: string;
  model: string;
  baseURL: string;
  apiKey: string;
};

/** 读一套 provider 的配置；没填 API Key 返回 null（= 这套不可用） */
function readProvider(id: ModelProviderId): ProviderConfig | null {
  if (id === "pangu") {
    const apiKey = process.env.HUAWEI_MAAS_API_KEY?.trim();
    if (!apiKey) return null;
    return {
      id,
      label: "华为云 MaaS（盘古）",
      model: process.env.HUAWEI_MAAS_MODEL?.trim() || DEFAULT_PANGU_MODEL,
      baseURL: process.env.HUAWEI_MAAS_BASE_URL?.trim() || DEFAULT_PANGU_BASE_URL,
      apiKey,
    };
  }

  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) return null;
  return {
    id,
    label: "DeepSeek",
    model: process.env.DEEPSEEK_MODEL?.trim() || DEFAULT_DEEPSEEK_MODEL,
    baseURL: process.env.DEEPSEEK_BASE_URL?.trim() || DEFAULT_DEEPSEEK_BASE_URL,
    apiKey,
  };
}

/**
 * 本次部署的模型顺序：首选在前，备选在后。
 * 只含已配置 API Key 的那些；一个都没配就是空数组。
 */
export function resolveProviders(): ProviderConfig[] {
  const preferred = process.env.AI_MODEL_PROVIDER?.trim().toLowerCase();
  const order: ModelProviderId[] =
    preferred === "deepseek" ? ["deepseek", "pangu"] : ["pangu", "deepseek"];

  return order
    .map(readProvider)
    .filter((p): p is ProviderConfig => p !== null);
}

function buildModel(config: ProviderConfig): LanguageModel {
  const client = createOpenAICompatible({
    name: config.id === "pangu" ? "huawei-maas" : "deepseek",
    baseURL: config.baseURL,
    headers: { Authorization: `Bearer ${config.apiKey}` },
  });
  return client(config.model);
}

/** 当前首选 provider 的配置；一个都没配时返回 null */
export function primaryProvider(): ProviderConfig | null {
  return resolveProviders()[0] ?? null;
}

/** 这个 provider 当前是否可用（配了 Key） */
export function isProviderConfigured(id: ModelProviderId): boolean {
  return readProvider(id) !== null;
}

/**
 * 主模型（首选 provider）。两个都没配时抛错——调用方需如实告诉用户去配 env。
 * 想带回退的调用请用 runWithModelFallback；这里给确实只需要一个模型的场景。
 */
export function getModel(): LanguageModel {
  const primary = primaryProvider();
  if (!primary) {
    throw new AppError(
      "没有可用的模型：请在 .env 至少配置 HUAWEI_MAAS_API_KEY 或 DEEPSEEK_API_KEY",
    );
  }
  return buildModel(primary);
}

/**
 * 判断一个错误值不值得换模型重试。
 *
 * 换模型**唯一能解决**的是「这家服务的可用性问题」：网络断了、超时、额度用完、
 * Key 失效、模型下线、5xx。参数不合法、schema 不匹配这些换谁都一样。
 */
export function isFallbackWorthy(error: unknown): boolean {
  if (error instanceof APICallError) {
    // SDK 已判过一轮：它认为可重试的（429、5xx、网络）都值得换一家试试
    if (error.isRetryable) return true;
    const status = error.statusCode;
    if (status === undefined) return true; // 无状态码通常是网络层失败
    // 5xx：对端服务不可用，换一家确实可能好
    if (status >= 500) return true;
    // 认证/授权/模型不存在/超时/限流：也换一家试试
    return status === 401 || status === 403 || status === 404 || status === 408 || status === 429;
  }
  // 缺少配置、模型名对不上：配置层面的问题，换另一套配置是对的
  if (error instanceof LoadSettingError || error instanceof NoSuchModelError) return true;

  // 其它（参数校验、schema、业务错误）：不换
  return false;
}

/**
 * 带自动回退的模型调用。
 *
 * `run` 收到一个已构好的模型，返回调用结果。首次用首选 provider；
 * 若抛出「可回退故障」且另有已配置的 provider，则换过去再跑一次。
 * 第二次仍失败就把这次的错误抛出去（不再继续换）。
 *
 * 回退发生在整次调用失败之后，失败的请求本来就没走完，不会重复计费。
 */
export async function runWithModelFallback<T>(
  run: (model: LanguageModel, config: ProviderConfig) => Promise<T>,
): Promise<T> {
  const providers = resolveProviders();
  if (providers.length === 0) {
    throw new AppError(
      "没有可用的模型：请在 .env 至少配置 HUAWEI_MAAS_API_KEY 或 DEEPSEEK_API_KEY",
    );
  }

  let lastError: unknown;
  for (let i = 0; i < providers.length; i++) {
    const config = providers[i];
    try {
      return await run(buildModel(config), config);
    } catch (error) {
      lastError = error;
      const next = providers[i + 1];
      if (!next || !isFallbackWorthy(error)) throw error;
      console.warn(
        `[model] ${config.label}（${config.model}）调用失败，回退到 ${next.label}：`,
        error instanceof Error ? error.message : error,
      );
    }
  }
  // 循环必然在上面 return 或 throw，这里只是让类型收窄
  throw lastError;
}
