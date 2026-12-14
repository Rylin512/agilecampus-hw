import { describe, expect, it } from "vitest";
import {
  composerHeight,
  imagesFromTransfer,
  namePastedImage,
  shouldSendOnEnter,
} from "@/lib/agent/composer-input";

// 输入框里最容易出错的三条规则：输入法选词、Shift+Enter、粘贴时只取图片。
// 组件本身没有 jsdom 基建，逻辑抽在 lib 里用 node 环境直接测。

function imageFile(name: string, type = "image/png", size = 8): File {
  return new File([new Uint8Array(size)], name, { type });
}

describe("shouldSendOnEnter", () => {
  it("普通 Enter 发送", () => {
    expect(shouldSendOnEnter({ key: "Enter" })).toBe(true);
  });

  it("Shift+Enter 不发送（换行）", () => {
    expect(shouldSendOnEnter({ key: "Enter", shiftKey: true })).toBe(false);
  });

  it("输入法选词中的 Enter 不发送", () => {
    expect(shouldSendOnEnter({ key: "Enter", isComposing: true })).toBe(false);
  });

  it("Safari 上 isComposing 已归 false，但 keyCode 仍是 229 时也不发送", () => {
    expect(shouldSendOnEnter({ key: "Enter", isComposing: false, keyCode: 229 })).toBe(false);
  });

  it("其它键一律不发送", () => {
    for (const key of ["a", "NumpadEnter", " ", "Escape"]) {
      expect(shouldSendOnEnter({ key })).toBe(false);
    }
    // 只认 Enter 字面量：小键盘回车在浏览器里 key 也是 "Enter"，这里确保不误伤别的写法
    expect(shouldSendOnEnter({ key: "NumpadEnter" })).toBe(false);
  });
});

describe("imagesFromTransfer", () => {
  it("没有数据时返回空数组", () => {
    expect(imagesFromTransfer(null)).toEqual([]);
    expect(imagesFromTransfer(undefined)).toEqual([]);
    expect(imagesFromTransfer({})).toEqual([]);
  });

  it("从 files 里取图片，忽略非图片", () => {
    const png = imageFile("a.png");
    const pdf = new File([new Uint8Array(4)], "b.pdf", { type: "application/pdf" });
    const got = imagesFromTransfer({ files: [png, pdf] });
    expect(got.map((f) => f.name)).toEqual(["a.png"]);
  });

  it("files 为空时从 items 里取（截图通常只在这里）", () => {
    const png = imageFile("shot.png");
    const got = imagesFromTransfer({
      files: [],
      items: [
        { kind: "string", type: "text/plain", getAsFile: () => null },
        { kind: "file", type: "image/png", getAsFile: () => png },
      ],
    });
    expect(got.map((f) => f.name)).toEqual(["shot.png"]);
  });

  it("files 与 items 指向同一张图时只取一次", () => {
    const png = imageFile("dup.png", "image/png", 12);
    const got = imagesFromTransfer({
      files: [png],
      items: [{ kind: "file", type: "image/png", getAsFile: () => png }],
    });
    expect(got).toHaveLength(1);
  });

  it("粘贴纯文本时返回空数组（调用方据此保留默认粘贴）", () => {
    const got = imagesFromTransfer({
      files: [],
      items: [{ kind: "string", type: "text/plain", getAsFile: () => null }],
    });
    expect(got).toEqual([]);
  });

  it("getAsFile 返回 null 的项被跳过", () => {
    const got = imagesFromTransfer({
      items: [{ kind: "file", type: "image/png", getAsFile: () => null }],
    });
    expect(got).toEqual([]);
  });
});

describe("namePastedImage", () => {
  it("截图没有文件名时补一个带时间戳的名字", () => {
    const raw = imageFile("", "image/jpeg");
    const named = namePastedImage(raw, 1700000000000);
    expect(named.name).toBe("粘贴的图片-1700000000000.jpg");
    expect(named.type).toBe("image/jpeg");
  });

  it("同一轮多张时序号不同", () => {
    const a = namePastedImage(imageFile("", "image/png"), 1, 0);
    const b = namePastedImage(imageFile("", "image/png"), 1, 1);
    expect(a.name).not.toBe(b.name);
    expect(b.name).toContain("-2");
  });

  it("已有文件名的原样保留", () => {
    const raw = imageFile("我的截图.png");
    expect(namePastedImage(raw, 1).name).toBe("我的截图.png");
  });

  it("未知图片类型退回 png 扩展名", () => {
    const raw = imageFile("", "image/x-unknown");
    expect(namePastedImage(raw, 5).name).toMatch(/\.png$/);
  });
});

describe("composerHeight", () => {
  it("单行内容不低于一行高度", () => {
    expect(composerHeight(10, 20, 16)).toBe(36);
  });

  it("多行按内容增高", () => {
    expect(composerHeight(76, 20, 16)).toBe(76);
  });

  it("超过最大行数就封顶", () => {
    expect(composerHeight(500, 20, 16, 6)).toBe(20 * 6 + 16);
  });
});
