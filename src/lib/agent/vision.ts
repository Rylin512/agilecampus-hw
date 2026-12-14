import type { ImagePart, UserContent } from "ai";
import { getAgentFileForDownload } from "./files";
import { readStoredContent } from "@/lib/blob-store";

/**
 * 图片进模型的接入点（预留）。
 *
 * 现状：盘古 `openpangu-2.1-pro` 是文本模型，看不了图。所以图片目前只以「文件清单」的形式
 * 出现在提示词里（fileId + 文件名 + 大小），正文要模型主动调 read_file 去取——
 * 而 read_file 对图片只会回一句「暂不支持抽取正文」。
 *
 * 以后换成视觉模型时，**只需要**：
 *   1. 把 `HUAWEI_MAAS_MODEL` 指到支持视觉的模型；
 *   2. 设置 `HUAWEI_MAAS_VISION=1`（告诉本模块可以往消息里塞图片）；
 * 前端、上传链路、附件表都不需要改——它们已经把图片原样存下来了。
 *
 * 不设这个开关时 `buildUserContent` 返回纯字符串，与现在完全一致。
 */

/** 视觉输入是否开启。默认关闭：模型不支持时把图片塞进去只会让请求直接失败。 */
export function visionEnabled(): boolean {
  const raw = process.env.HUAWEI_MAAS_VISION?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

/** 单张图片进模型的上限：视觉 token 很贵，超大的图先挡在门外 */
export const VISION_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * 视觉模型接受的图片类型。其它（HEIC、TIFF 等）暂不送——
 * 各家兼容接口支持面不一，送过去只会 400。
 */
const VISION_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export function isVisionImage(mimeType: string | null | undefined, size?: number): boolean {
  if (!mimeType || !VISION_MIME.has(mimeType)) return false;
  if (size !== undefined && size > VISION_IMAGE_MAX_BYTES) return false;
  return true;
}

/**
 * 把这一轮的图片附件读成 ImagePart。
 *
 * 调用方只在 `visionEnabled()` 为真时才调它——读字节有 IO 成本，模型看不了的时候不该付。
 * 单张失败（文件丢了、太大、类型不支持）只跳过那一张，不影响这一轮的文字与其它图片：
 * 用户至少还能把问题问出去，不至于因为一张坏图整轮 500。
 */
export async function loadImagePartsForModel(
  actorId: string,
  attachments: ReadonlyArray<{ id: string; filename: string; mimeType: string | null; size: number }>,
): Promise<ImagePart[]> {
  const candidates = attachments.filter((a) => isVisionImage(a.mimeType, a.size));
  if (candidates.length === 0) return [];

  const parts = await Promise.all(
    candidates.map(async (att): Promise<ImagePart | null> => {
      try {
        const row = await getAgentFileForDownload(actorId, att.id);
        const bytes = await readStoredContent(row, VISION_IMAGE_MAX_BYTES);
        return {
          type: "image",
          image: new Uint8Array(bytes),
          mediaType: att.mimeType ?? undefined,
        };
      } catch (e) {
        console.error(`[agent] 读取图片附件失败，已跳过：${att.filename}`, e);
        return null;
      }
    }),
  );

  return parts.filter((p): p is ImagePart => p !== null);
}

/**
 * 组装这一轮的用户消息。
 *
 * 没有图片、或视觉未开启 → 直接返回字符串（与旧行为逐字节一致）。
 * 有图片且视觉开启 → 返回 `[{type:"text"}, ...图片]`，多模态模型能同时看到文字与图。
 *
 * 图片排在文字之后，并在文字里注明「共几张、按顺序对应」——
 * 各家模型的图文交错处理不完全一致，先把文字放前面最稳。
 */
export async function buildUserContent(input: {
  actorId: string;
  promptText: string;
  images: ReadonlyArray<{ id: string; filename: string; mimeType: string | null; size: number }>;
}): Promise<UserContent> {
  if (!visionEnabled() || input.images.length === 0) return input.promptText;

  const parts = await loadImagePartsForModel(input.actorId, input.images);
  if (parts.length === 0) return input.promptText;

  const names = input.images
    .filter((a) => isVisionImage(a.mimeType, a.size))
    .slice(0, parts.length)
    .map((a, i) => `${i + 1}. ${a.filename}`)
    .join("\n");

  return [
    {
      type: "text",
      text: `${input.promptText}\n\n【本轮还附了 ${parts.length} 张图片，按下列顺序紧随其后】\n${names}`,
    },
    ...parts,
  ];
}
