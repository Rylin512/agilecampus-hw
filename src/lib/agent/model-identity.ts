import type { LanguageModel } from "ai";
import { primaryProvider, resolveProviders, type ProviderConfig } from "./model";

/**
 * 告诉助手「自己底层是什么模型」。
 *
 * 标准版与 hw 版共用同一份系统提示词，过去两边都不提模型名，问起来模型只能猜，
 * 于是容易出现「我是 GPT」「我是 Claude」之类的错误自述。
 *
 * 现在两套 API 可以并存并自动回退，所以身份不能只看 env 里填了谁——
 * 必须按**这次实际调用的**那家来说，否则盘古挂了回退到 DeepSeek 时它会自称盘古。
 */
export type ModelIdentity = { provider: string; model: string };

function describe(config: ProviderConfig): ModelIdentity {
  return { provider: config.label, model: config.model };
}

/** 首选 provider 的身份；一个都没配时按 DeepSeek 缺省值兜底（调用前会先报「没有可用模型」） */
export function getModelIdentity(): ModelIdentity {
  const primary = primaryProvider();
  if (primary) return describe(primary);
  return {
    provider: "DeepSeek",
    model: process.env.DEEPSEEK_MODEL ?? "deepseek-v4-flash",
  };
}

/** 按指定 provider 生成身份段；给带自动回退的调用用 */
export function modelIdentityPromptFor(config: ProviderConfig): string {
  return buildIdentityPrompt(describe(config));
}

/** 按首选 provider 生成身份段（不做回退的调用点用） */
export function modelIdentityPrompt(): string {
  return buildIdentityPrompt(getModelIdentity());
}

function buildIdentityPrompt({ provider, model }: ModelIdentity): string {
  return `## 你的底层模型
你由 ${provider} 的 ${model} 提供推理。用户问「你是什么模型」「底层模型是什么」时，如实说明这一点；
不要自称 GPT、Claude 或其他厂商的模型，也不要猜测或编造版本号。`;
}

/**
 * 把一个已解析的模型对象映射回配置，用于在不回退的调用点补身份说明。
 * 只在 `model` 就是本模块构建出来的模型时有意义；拿不到配置时退回首选 provider。
 */
export function identityForModel(model: LanguageModel): ModelIdentity {
  // AI SDK 的模型对象没有稳定可读的 provider 标识，这里按 modelId 反查已配置的 provider；
  // 匹配不上（例如测试注入的 Mock）就按首选 provider 说明，不影响测试断言。
  const modelId = (model as { modelId?: string }).modelId;
  const match = resolveProviders().find((p) => p.model === modelId);
  return describe(match ?? primaryProvider() ?? {
    id: "deepseek",
    label: "DeepSeek",
    model: process.env.DEEPSEEK_MODEL ?? "deepseek-v4-flash",
    baseURL: "",
    apiKey: "",
  });
}
