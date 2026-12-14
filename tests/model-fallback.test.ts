import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APICallError, LoadSettingError } from "@ai-sdk/provider";
import {
  getModel,
  isFallbackWorthy,
  primaryProvider,
  resolveProviders,
  runWithModelFallback,
} from "@/lib/agent/model";

// 回退逻辑不连真模型：这里只验「谁可用、谁先上、什么错才换人」。
// 模型的真实调用由各调用点的现有测试覆盖（它们注入 MockLanguageModelV2）。

const KEYS = ["HUAWEI_MAAS_API_KEY", "HUAWEI_MAAS_MODEL", "DEEPSEEK_API_KEY", "DEEPSEEK_MODEL", "AI_MODEL_PROVIDER"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

function apiError(opts: { status?: number; retryable?: boolean } = {}) {
  return new APICallError({
    message: `HTTP ${opts.status ?? "?"}`,
    url: "https://example.test/v1/chat",
    requestBodyValues: {},
    statusCode: opts.status,
    isRetryable: opts.retryable ?? false,
  });
}

describe("resolveProviders", () => {
  it("两个都没配时为空", () => {
    expect(resolveProviders()).toEqual([]);
    expect(primaryProvider()).toBeNull();
  });

  it("只配盘古 → 只有盘古", () => {
    process.env.HUAWEI_MAAS_API_KEY = "pk";
    const list = resolveProviders();
    expect(list.map((p) => p.id)).toEqual(["pangu"]);
    expect(list[0].model).toBe("openpangu-2.1-pro");
  });

  it("都配了时默认盘古在前、DeepSeek 在后", () => {
    process.env.HUAWEI_MAAS_API_KEY = "pk";
    process.env.DEEPSEEK_API_KEY = "dk";
    const list = resolveProviders();
    expect(list.map((p) => p.id)).toEqual(["pangu", "deepseek"]);
    expect(list.map((p) => p.model)).toEqual(["openpangu-2.1-pro", "deepseek-v4-flash"]);
  });

  it("AI_MODEL_PROVIDER=deepseek 时把 DeepSeek 提到首位", () => {
    process.env.HUAWEI_MAAS_API_KEY = "pk";
    process.env.DEEPSEEK_API_KEY = "dk";
    process.env.AI_MODEL_PROVIDER = "deepseek";
    expect(resolveProviders().map((p) => p.id)).toEqual(["deepseek", "pangu"]);
  });

  it("首选没配 Key 时自动只剩另一套", () => {
    process.env.DEEPSEEK_API_KEY = "dk";
    process.env.AI_MODEL_PROVIDER = "pangu";
    const list = resolveProviders();
    expect(list.map((p) => p.id)).toEqual(["deepseek"]);
  });

  it("自定义模型名生效", () => {
    process.env.HUAWEI_MAAS_API_KEY = "pk";
    process.env.HUAWEI_MAAS_MODEL = "openpangu-2.0-flash";
    expect(resolveProviders()[0].model).toBe("openpangu-2.0-flash");
  });

  it("API Key 只有空白时不当作已配置", () => {
    process.env.HUAWEI_MAAS_API_KEY = "   ";
    expect(resolveProviders()).toEqual([]);
  });
});

describe("getModel", () => {
  it("两套都没配时抛错并说明要配哪个", () => {
    expect(() => getModel()).toThrow(/HUAWEI_MAAS_API_KEY 或 DEEPSEEK_API_KEY/);
  });

  it("配了任一套就能拿到模型", () => {
    process.env.DEEPSEEK_API_KEY = "dk";
    expect(getModel()).toBeTruthy();
  });
});

describe("isFallbackWorthy", () => {
  it("网络层失败（无状态码）值得回退", () => {
    expect(isFallbackWorthy(apiError())).toBe(true);
  });

  it("429 / 5xx / 401 / 403 / 404 / 408 值得回退", () => {
    for (const status of [401, 403, 404, 408, 429, 500, 502, 503]) {
      expect(isFallbackWorthy(apiError({ status })), String(status)).toBe(true);
    }
  });

  it("SDK 标为可重试的一律回退", () => {
    expect(isFallbackWorthy(apiError({ status: 400, retryable: true }))).toBe(true);
  });

  it("400 参数错误不回退（换模型也一样错）", () => {
    expect(isFallbackWorthy(apiError({ status: 400 }))).toBe(false);
  });

  it("配置类错误值得换另一套", () => {
    expect(isFallbackWorthy(new LoadSettingError({ message: "missing key" }))).toBe(true);
  });

  it("普通业务错误不回退", () => {
    expect(isFallbackWorthy(new Error("schema mismatch"))).toBe(false);
    expect(isFallbackWorthy("boom")).toBe(false);
  });
});

describe("runWithModelFallback", () => {
  it("两套都没配时抛出可读错误", async () => {
    await expect(runWithModelFallback(async () => "ok")).rejects.toThrow(/没有可用的模型/);
  });

  it("首选成功时不碰备选", async () => {
    process.env.HUAWEI_MAAS_API_KEY = "pk";
    process.env.DEEPSEEK_API_KEY = "dk";
    const seen: string[] = [];
    const out = await runWithModelFallback(async (_model, config) => {
      seen.push(config.id);
      return "done";
    });
    expect(out).toBe("done");
    expect(seen).toEqual(["pangu"]);
  });

  it("首选报可回退故障 → 换备选重试一次", async () => {
    process.env.HUAWEI_MAAS_API_KEY = "pk";
    process.env.DEEPSEEK_API_KEY = "dk";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const seen: string[] = [];
    const out = await runWithModelFallback(async (_model, config) => {
      seen.push(config.id);
      if (config.id === "pangu") throw apiError({ status: 503 });
      return "from-deepseek";
    });
    expect(out).toBe("from-deepseek");
    expect(seen).toEqual(["pangu", "deepseek"]);
  });

  it("首选报不可回退故障 → 直接抛出，不做第二次调用", async () => {
    process.env.HUAWEI_MAAS_API_KEY = "pk";
    process.env.DEEPSEEK_API_KEY = "dk";
    const seen: string[] = [];
    await expect(
      runWithModelFallback(async (_model, config) => {
        seen.push(config.id);
        throw apiError({ status: 400 });
      }),
    ).rejects.toThrow();
    expect(seen).toEqual(["pangu"]);
  });

  it("两套都失败 → 抛出第二次的错误，不会无限重试", async () => {
    process.env.HUAWEI_MAAS_API_KEY = "pk";
    process.env.DEEPSEEK_API_KEY = "dk";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const seen: string[] = [];
    await expect(
      runWithModelFallback(async (_model, config) => {
        seen.push(config.id);
        throw apiError({ status: config.id === "pangu" ? 503 : 500 });
      }),
    ).rejects.toThrow();
    expect(seen).toEqual(["pangu", "deepseek"]);
  });

  it("只配一套时没有备选，失败即抛", async () => {
    process.env.DEEPSEEK_API_KEY = "dk";
    const seen: string[] = [];
    await expect(
      runWithModelFallback(async (_model, config) => {
        seen.push(config.id);
        throw apiError({ status: 503 });
      }),
    ).rejects.toThrow();
    expect(seen).toEqual(["deepseek"]);
  });

  it("回调拿到的是实际 provider 的配置（身份说明要跟着它走）", async () => {
    process.env.HUAWEI_MAAS_API_KEY = "pk";
    process.env.DEEPSEEK_API_KEY = "dk";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let used: { id: string; label: string; model: string } | null = null;
    await runWithModelFallback(async (_model, config) => {
      if (config.id === "pangu") throw apiError({ status: 503 });
      used = { id: config.id, label: config.label, model: config.model };
      return "ok";
    });
    expect(used).toMatchObject({ id: "deepseek", label: "DeepSeek", model: "deepseek-v4-flash" });
  });
});
