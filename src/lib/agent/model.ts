import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import { AppError } from "@/lib/errors";

// 华为云 MaaS（ModelArts Studio）盘古大模型：OpenAI 兼容接口，仅支持「西南-贵阳一」区域。
// 默认 openpangu-2.1-pro（支持 Function Call，适配项目管理助手的工具调用）；
// 可经 HUAWEI_MAAS_MODEL 换 openpangu-2.0-pro / openpangu-2.0-flash。
const DEFAULT_MODEL = "openpangu-2.1-pro";

// 仅在生产（route 未注入 model）时调用；测试注入 MockLanguageModelV2，不触达此函数
export function getModel(): LanguageModel {
  const apiKey = process.env.HUAWEI_MAAS_API_KEY;
  if (!apiKey) throw new AppError("华为云 MaaS 未配置：请在 .env 设置 HUAWEI_MAAS_API_KEY");
  const huaweiMaas = createOpenAICompatible({
    name: "huawei-maas",
    baseURL: process.env.HUAWEI_MAAS_BASE_URL ?? "https://api.modelarts-maas.com/openai/v1",
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  return huaweiMaas(process.env.HUAWEI_MAAS_MODEL ?? DEFAULT_MODEL);
}
