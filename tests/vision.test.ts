import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  VISION_IMAGE_MAX_BYTES,
  buildUserContent,
  isVisionImage,
  visionEnabled,
} from "@/lib/agent/vision";

// 把落库/读盘换成替身：这里只验「怎么组装成 ImagePart」，不连数据库。
const store = vi.hoisted(() => ({
  rows: new Map<string, { mimeType: string | null }>(),
  failIds: new Set<string>(),
}));

vi.mock("@/lib/agent/files", () => ({
  getAgentFileForDownload: async (_actorId: string, id: string) => {
    if (store.failIds.has(id)) throw new Error("文件不存在");
    const row = store.rows.get(id);
    if (!row) throw new Error("文件不存在");
    return { id, filename: "x.png", mimeType: row.mimeType, size: 3, data: new Uint8Array([1, 2, 3]), storageKey: null };
  },
}));

vi.mock("@/lib/blob-store", () => ({
  readStoredContent: async (row: { data?: Uint8Array | null }) => Buffer.from(row.data ?? []),
}));

// 视觉接入点：默认关闭时必须与旧行为逐字节一致；开启后要能组出 ImagePart。

const ORIGINAL = process.env.HUAWEI_MAAS_VISION;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.HUAWEI_MAAS_VISION;
  else process.env.HUAWEI_MAAS_VISION = ORIGINAL;
});

describe("visionEnabled", () => {
  it("未设置时默认关闭", () => {
    delete process.env.HUAWEI_MAAS_VISION;
    expect(visionEnabled()).toBe(false);
  });

  it("1 / true / yes 视为开启", () => {
    for (const value of ["1", "true", "TRUE", "yes", " Yes "]) {
      process.env.HUAWEI_MAAS_VISION = value;
      expect(visionEnabled(), value).toBe(true);
    }
  });

  it("其它值一律当作关闭", () => {
    for (const value of ["0", "false", "", "on", "y"]) {
      process.env.HUAWEI_MAAS_VISION = value;
      expect(visionEnabled(), JSON.stringify(value)).toBe(false);
    }
  });
});

describe("isVisionImage", () => {
  it("只认四种常见图片类型", () => {
    for (const mime of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
      expect(isVisionImage(mime), mime).toBe(true);
    }
  });

  it("HEIC / TIFF / PDF / 空值都不送", () => {
    for (const mime of ["image/heic", "image/tiff", "application/pdf", null, undefined, ""]) {
      expect(isVisionImage(mime), String(mime)).toBe(false);
    }
  });

  it("超过大小上限的不送", () => {
    expect(isVisionImage("image/png", VISION_IMAGE_MAX_BYTES)).toBe(true);
    expect(isVisionImage("image/png", VISION_IMAGE_MAX_BYTES + 1)).toBe(false);
  });
});

describe("buildUserContent", () => {
  const image = { id: "f1", filename: "截图.png", mimeType: "image/png", size: 1024 };

  it("视觉关闭时原样返回字符串（与旧行为一致）", async () => {
    delete process.env.HUAWEI_MAAS_VISION;
    const content = await buildUserContent({
      actorId: "u1",
      promptText: "看看这个",
      images: [image],
    });
    expect(content).toBe("看看这个");
  });

  it("没有图片时原样返回字符串", async () => {
    process.env.HUAWEI_MAAS_VISION = "1";
    const content = await buildUserContent({ actorId: "u1", promptText: "你好", images: [] });
    expect(content).toBe("你好");
  });

  it("开启但全是非图片附件时仍返回字符串", async () => {
    process.env.HUAWEI_MAAS_VISION = "1";
    const content = await buildUserContent({
      actorId: "u1",
      promptText: "读这份文档",
      images: [{ id: "d1", filename: "a.pdf", mimeType: "application/pdf", size: 100 }],
    });
    expect(content).toBe("读这份文档");
  });

  describe("开启后组装多段内容", () => {
    beforeEach(() => {
      process.env.HUAWEI_MAAS_VISION = "1";
      store.rows.clear();
      store.failIds.clear();
      vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());

    it("文字在前、图片在后，并注明张数与顺序", async () => {
      store.rows.set("f1", { mimeType: "image/png" });
      store.rows.set("f2", { mimeType: "image/jpeg" });
      const content = await buildUserContent({
        actorId: "u1",
        promptText: "对比这两张图",
        images: [
          { id: "f1", filename: "第一张.png", mimeType: "image/png", size: 3 },
          { id: "f2", filename: "第二张.jpg", mimeType: "image/jpeg", size: 3 },
        ],
      });
      expect(Array.isArray(content)).toBe(true);
      const parts = content as Array<{ type: string; text?: string; image?: unknown; mediaType?: string }>;
      expect(parts).toHaveLength(3);
      expect(parts[0].type).toBe("text");
      expect(parts[0].text).toContain("对比这两张图");
      expect(parts[0].text).toContain("2 张图片");
      expect(parts[0].text).toContain("1. 第一张.png");
      expect(parts[1]).toMatchObject({ type: "image", mediaType: "image/png" });
      expect(parts[2]).toMatchObject({ type: "image", mediaType: "image/jpeg" });
      expect(parts[1].image).toBeInstanceOf(Uint8Array);
    });

    it("单张读取失败只跳过那一张，不拖垮整轮", async () => {
      store.rows.set("ok", { mimeType: "image/png" });
      store.failIds.add("bad");
      const content = await buildUserContent({
        actorId: "u1",
        promptText: "看看",
        images: [
          { id: "bad", filename: "坏的.png", mimeType: "image/png", size: 3 },
          { id: "ok", filename: "好的.png", mimeType: "image/png", size: 3 },
        ],
      });
      const parts = content as Array<{ type: string }>;
      expect(parts.filter((p) => p.type === "image")).toHaveLength(1);
    });

    it("全部读取失败时退回纯字符串，保证问题问得出去", async () => {
      store.failIds.add("a");
      const content = await buildUserContent({
        actorId: "u1",
        promptText: "还在吗",
        images: [{ id: "a", filename: "x.png", mimeType: "image/png", size: 3 }],
      });
      expect(content).toBe("还在吗");
    });

    it("超过大小上限的图片不读也不送", async () => {
      store.rows.set("big", { mimeType: "image/png" });
      const content = await buildUserContent({
        actorId: "u1",
        promptText: "大图",
        images: [{ id: "big", filename: "big.png", mimeType: "image/png", size: VISION_IMAGE_MAX_BYTES + 1 }],
      });
      expect(content).toBe("大图");
    });
  });
});
