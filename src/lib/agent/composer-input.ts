/**
 * 助手输入框的纯逻辑：回车要不要发送、剪贴板/拖拽里的图片怎么取。
 *
 * 放在 lib 里而不是组件内，是为了能在 node 环境的 vitest 里直接测——
 * 仓库没有 jsdom 基建，这三条规则又最容易在输入法、Shift+Enter 上出错。
 */

/** 一次键盘事件里与「是否发送」相关的字段（KeyboardEvent 的最小子集） */
export type EnterKeyInfo = {
  key: string;
  shiftKey?: boolean;
  /** 输入法正在选词。用 nativeEvent.isComposing 取，React 的合成事件没有这个字段 */
  isComposing?: boolean;
  /** Safari 上 isComposing 在 compositionend 之后那次 keydown 会是 false，用 229 兜底 */
  keyCode?: number;
};

/**
 * 回车是否应该把这条发出去。
 * - 只认 Enter：其他键一律不发
 * - 输入法选词中：不发（中文/日文按回车是确认候选词，不是发送）
 * - Shift+Enter：不发，交给浏览器换行
 */
export function shouldSendOnEnter(e: EnterKeyInfo): boolean {
  if (e.key !== "Enter") return false;
  if (e.isComposing || e.keyCode === 229) return false;
  if (e.shiftKey) return false;
  return true;
}

/** 剪贴板/拖拽数据的读取子集：ClipboardEvent.clipboardData 与 DragEvent.dataTransfer 形状一致 */
export type TransferLike = {
  files?: ArrayLike<File> | null;
  items?: ArrayLike<{ kind: string; type: string; getAsFile(): File | null }> | null;
};

const IMAGE_EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};

/**
 * 从剪贴板或拖拽数据里取出图片文件。
 *
 * 只取 image/*：粘贴纯文本、粘贴 HTML 时返回空数组，调用方据此保留浏览器默认行为。
 * `files` 和 `items` 都看一遍——从文件管理器拖进来的只有 files，
 * 截图工具与浏览器「复制图片」放进来的通常只在 items 里。
 */
export function imagesFromTransfer(data: TransferLike | null | undefined): File[] {
  if (!data) return [];
  const out: File[] = [];
  const seen = new Set<string>();

  const push = (file: File | null) => {
    if (!file || !file.type.startsWith("image/")) return;
    // 同一次事件里 files 与 items 常是同一个对象，按 名字+大小+类型 去重
    const key = `${file.name}|${file.size}|${file.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(file);
  };

  const files = data.files;
  if (files) for (let i = 0; i < files.length; i++) push(files[i] ?? null);

  const items = data.items;
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || item.kind !== "file" || !item.type.startsWith("image/")) continue;
      push(item.getAsFile());
    }
  }

  return out;
}

/**
 * 粘贴进来的图片往往没有文件名（截图就是空串），落库和下载都要靠扩展名识别类型。
 * 统一补一个带时间戳的名字，避免同一轮粘贴多张时重名。
 */
export function namePastedImage(file: File, now = Date.now(), index = 0): File {
  const hasName = file.name.trim().length > 0 && file.name.includes(".");
  if (hasName) return file;
  const ext = IMAGE_EXTENSION[file.type] ?? "png";
  const suffix = index > 0 ? `-${index + 1}` : "";
  const name = `粘贴的图片-${now}${suffix}.${ext}`;
  return new File([file], name, { type: file.type, lastModified: file.lastModified });
}

/** 输入框自动增高：按内容撑开，上限几行 */
export const COMPOSER_MAX_ROWS = 6;

/**
 * 给 textarea 算一个贴合内容的像素高度。
 * `lineHeight` 与 `padding` 由调用方从计算样式里取，避免把主题里的字号写死在这。
 */
export function composerHeight(
  scrollHeight: number,
  lineHeight: number,
  paddingY: number,
  maxRows = COMPOSER_MAX_ROWS,
): number {
  const max = lineHeight * maxRows + paddingY;
  return Math.min(Math.max(scrollHeight, lineHeight + paddingY), max);
}
