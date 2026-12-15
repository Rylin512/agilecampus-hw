import { describe, it, expect, beforeEach, beforeAll, afterAll } from "vitest";
import { createApiToken } from "@/lib/api-token";
import { GET as libraryContent } from "@/app/api/agent/library/items/[itemId]/content/route";
import { GET as attachmentDownload } from "@/app/api/agent/attachments/[attachmentId]/route";
import { uploadToLibrary } from "@/lib/library/upload";
import { resetDb } from "./helpers";
import {
  addTextAttachment,
  makeDocScene,
  setupTempUploadDir,
  teardownTempUploadDir,
} from "./documents-helpers";

beforeAll(setupTempUploadDir);
afterAll(teardownTempUploadDir);
beforeEach(resetDb);

function streamOf(text: string) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

function bearerReq(url: string, token?: string) {
  return new Request(url, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

async function seedLibraryFile(ownerId: string, filename: string, content: string) {
  const res = await uploadToLibrary(
    ownerId,
    { kind: "personal", userId: ownerId },
    { folderId: null, filename, mimeType: "text/plain", stream: streamOf(content) },
  );
  return res.itemId;
}

describe("Bearer 资源库下载路由（/api/agent/library/items/:id/content）", () => {
  it("无令牌 401、伪造令牌 401、缺 read 权限域 403", async () => {
    const s = await makeDocScene();
    const itemId = await seedLibraryFile(s.owner.id, "资料.txt", "库内正文");
    const url = `http://test/api/agent/library/items/${itemId}/content`;
    const ctx = { params: Promise.resolve({ itemId }) };

    expect((await libraryContent(bearerReq(url), ctx)).status).toBe(401);
    expect((await libraryContent(bearerReq(url, "ac_forged-token"), ctx)).status).toBe(401);

    const { token: noRead } = await createApiToken(s.owner.id, "无读取令牌", {
      scopes: ["library:write"],
    });
    expect((await libraryContent(bearerReq(url, noRead), ctx)).status).toBe(403);
  });

  it("成员令牌下载成功（正文与版本头）；跨团队外人 404；版本号校验", async () => {
    const s = await makeDocScene();
    const itemId = await seedLibraryFile(s.owner.id, "资料.txt", "库内正文");
    const url = `http://test/api/agent/library/items/${itemId}/content`;
    const ctx = { params: Promise.resolve({ itemId }) };
    const { token: ownerToken } = await createApiToken(s.owner.id, "读取令牌", {
      scopes: ["read"],
    });
    const { token: outsiderToken } = await createApiToken(s.outsider.id, "外人令牌", {
      scopes: ["read"],
    });

    const ok = await libraryContent(bearerReq(url, ownerToken), ctx);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("x-library-version")).toBe("1");
    expect(await ok.text()).toBe("库内正文");

    // 非成员：与不存在同为 404，不泄露存在性
    expect((await libraryContent(bearerReq(url, outsiderToken), ctx)).status).toBe(404);
    expect(
      (await libraryContent(bearerReq(`${url}?version=99`, ownerToken), ctx)).status,
    ).toBe(404);
    expect(
      (await libraryContent(bearerReq(`${url}?version=abc`, ownerToken), ctx)).status,
    ).toBe(400);
    expect(
      (
        await libraryContent(bearerReq("http://test/api/agent/library/items/not-a-uuid/content", ownerToken), {
          params: Promise.resolve({ itemId: "not-a-uuid" }),
        })
      ).status,
    ).toBe(404);
  });
});

describe("Bearer 任务附件下载路由收紧（/api/agent/attachments/:id）", () => {
  it("无令牌 401、缺 read 权限域 403、外人 403、成员下载成功", async () => {
    const s = await makeDocScene();
    const att = await addTextAttachment(s.owner.id, s.task.id, "notes.txt", "附件正文");
    const url = `http://test/api/agent/attachments/${att.id}`;
    const ctx = { params: Promise.resolve({ attachmentId: att.id }) };

    expect((await attachmentDownload(bearerReq(url), ctx)).status).toBe(401);

    const { token: noRead } = await createApiToken(s.owner.id, "无读取令牌", {
      scopes: ["task:write"],
    });
    expect((await attachmentDownload(bearerReq(url, noRead), ctx)).status).toBe(403);

    const { token: outsiderToken } = await createApiToken(s.outsider.id, "外人令牌", {
      scopes: ["read"],
    });
    expect((await attachmentDownload(bearerReq(url, outsiderToken), ctx)).status).toBe(403);

    const { token: ownerToken } = await createApiToken(s.owner.id, "读取令牌", {
      scopes: ["read"],
    });
    const ok = await attachmentDownload(bearerReq(url, ownerToken), ctx);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("附件正文");
  });
});
