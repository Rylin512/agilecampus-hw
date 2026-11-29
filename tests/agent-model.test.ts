import { describe, it, expect, afterEach } from "vitest";
import { getModel } from "@/lib/agent/model";
import { AppError } from "@/lib/errors";

const ENV_KEYS = ["HUAWEI_MAAS_API_KEY", "HUAWEI_MAAS_BASE_URL", "HUAWEI_MAAS_MODEL"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("getModel：华为云 MaaS 配置", () => {
  it("未配置 API Key 时给出明确报错", () => {
    delete process.env.HUAWEI_MAAS_API_KEY;
    expect(() => getModel()).toThrowError(AppError);
    expect(() => getModel()).toThrowError(/HUAWEI_MAAS_API_KEY/);
  });

  it("默认使用 openpangu-2.1-pro，且可经环境变量覆盖", () => {
    process.env.HUAWEI_MAAS_API_KEY = "test-key";
    delete process.env.HUAWEI_MAAS_MODEL;
    const model = getModel() as { modelId?: string };
    expect(model.modelId).toBe("openpangu-2.1-pro");

    process.env.HUAWEI_MAAS_MODEL = "openpangu-2.0-flash";
    const overridden = getModel() as { modelId?: string };
    expect(overridden.modelId).toBe("openpangu-2.0-flash");
  });
});