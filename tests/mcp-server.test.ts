import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { aiProposals, dmContacts, dmGroupMembers, dmMessages } from "@/db/schema";
import {
  createApiToken,
  listApiTokens,
  revokeApiToken,
  updateApiTokenPolicy,
  verifyApiToken,
  verifyApiTokenWithPolicy,
} from "@/lib/api-token";
import { authenticateBearer, authenticateBearerWithPolicy } from "@/lib/agent-auth";
import { createMilestone, createProject } from "@/lib/project";
import { createTask, getTaskDetail } from "@/lib/task";
import { createTeam, getTeamForMember, joinTeam } from "@/lib/team";
import { sendDm } from "@/lib/dm";
import { createGroup, sendGroupMessage } from "@/lib/group-chat";
import { createUser } from "@/lib/user";
import { inputSchemaFor, listCatalog, listMcpTools, requiredScopeFor, toolNameToAction } from "@/lib/mcp/catalog";
import { GHOST_CAPABLE_ACTIONS, type CallToolResult } from "@/lib/mcp/server";
import {
  PLATFORM_ACTIONS,
  listPlatformActions,
  runPlatformAction,
} from "@/lib/agent/platform-actions";
import { DELETE, GET, POST as mcpRoute } from "@/app/api/mcp/route";
import { POST as sandboxRoute } from "@/app/api/mcp/sandbox/route";
import { POST as actionRoute } from "@/app/api/agent/actions/route";
import {
  createTokenAction,
  setTokenExecutionModeAction,
  updateTokenPolicyAction,
} from "@/app/(app)/settings/actions";
import {
  DEFAULT_TOKEN_SCOPES,
  TOKEN_SCOPES,
  type ProposalView,
  type TokenScope,
} from "@/lib/proposals/types";
import { ensureProjectSkillFile, readProjectSkillFileForAgent } from "@/lib/library/project-skill";
import { uploadToLibrary } from "@/lib/library/upload";
import { resetDb } from "./helpers";
import { setupTempUploadDir, teardownTempUploadDir } from "./documents-helpers";

beforeAll(setupTempUploadDir);
afterAll(teardownTempUploadDir);

// 沙盒与设置页的 server action 都只认 session —— 同 tests/agent-conversations-api.test.ts 的做法
const authMock = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/auth", () => ({
  auth: async () => (authMock.userId ? { user: { id: authMock.userId } } : null),
  unstable_update: async () => {},
}));
// 设置页的 server action 会 revalidate 当前页：与 tests/settings-assistant-reset.test.ts 一样替身掉
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

type RpcBody = {
  jsonrpc?: string;
  id?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
};

type ToolResultView = CallToolResult & { structuredContent?: Record<string, unknown> };

type McpTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
};

function mcpRequest(body: unknown, token?: string, headers: Record<string, string> = {}) {
  return new Request("http://test/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function rpc(body: unknown, token?: string, headers: Record<string, string> = {}) {
  const res = await mcpRoute(mcpRequest(body, token, headers));
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    body: text ? (JSON.parse(text) as RpcBody) : null,
  };
}

function callReq(
  name: string,
  args?: Record<string, unknown>,
  meta?: Record<string, unknown>,
  id: number | string = 1,
) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args ?? {}, ...(meta ? { _meta: meta } : {}) },
  };
}

function toolResultOf(body: RpcBody): ToolResultView {
  return body.result as ToolResultView;
}

function resultText(body: RpcBody): string {
  return toolResultOf(body).content[0]?.text ?? "";
}

function proposalOf(body: RpcBody): ProposalView {
  return (toolResultOf(body).structuredContent as { proposal: ProposalView }).proposal;
}

async function toolsOf(token: string): Promise<McpTool[]> {
  const res = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, token);
  return (res.body?.result as { tools: McpTool[] }).tools;
}

async function makeUser(label: string, identity?: "teacher" | "student") {
  return createUser({ email: `${label}@example.com`, password: "password123", name: label, identity });
}

async function proposalsFor(projectId: string) {
  return db.select().from(aiProposals).where(eq(aiProposals.projectId, projectId));
}

function sandboxRequest(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://test/api/mcp/sandbox", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function actionRequest(action: string, input: unknown, token: string) {
  return new Request("http://test/api/agent/actions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, input }),
  });
}

type SceneOptions = { executionMode?: "ghost_review" | "direct"; scopes?: TokenScope[] };

// owner = 团队 admin；student = 普通成员；outsider 与团队无关。task 是分配给 student 的顶层任务。
async function scene(options: SceneOptions = {}) {
  const owner = await makeUser("owner");
  const student = await makeUser("student");
  const outsider = await makeUser("outsider");
  const team = await createTeam(owner.id, "东吴实验室");
  await joinTeam(student.id, team.inviteCode);
  const project = await createProject(owner.id, team.id, { name: "赤壁演习" });
  const task = await createTask(owner.id, project.id, { title: "调研", assigneeId: student.id });
  const { token } = await createApiToken(owner.id, "测试令牌", {
    executionMode: options.executionMode,
    scopes: options.scopes,
  });
  const { token: outsiderToken } = await createApiToken(outsider.id, "外人令牌");
  return { owner, student, outsider, team, project, task, token, outsiderToken };
}

beforeEach(resetDb);

describe("POST /api/mcp 传输层与鉴权", () => {
  it("无令牌 → 401，并提示 Bearer", async () => {
    const res = await rpc(callReq("project__list"));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
  });

  it("伪造令牌 → 401", async () => {
    expect((await rpc(callReq("project__list"), "ac_forged")).status).toBe(401);
  });

  it("Content-Type 不是 JSON → 415", async () => {
    const { token } = await scene();
    const res = await mcpRoute(
      new Request("http://test/api/mcp", {
        method: "POST",
        headers: { "content-type": "text/plain", authorization: `Bearer ${token}` },
        body: "{}",
      }),
    );
    expect(res.status).toBe(415);
  });

  it("跨站 Origin → 403", async () => {
    const { token } = await scene();
    // Node 的 Request 不会像浏览器那样自动带 Host，这里显式给，才模拟得出「Origin 与 Host 不一致」
    const crossSite = await rpc(callReq("project__list"), token, {
      origin: "http://evil.test",
      host: "test",
    });
    expect(crossSite.status).toBe(403);
    expect((await rpc(callReq("project__list"), token, { origin: "http://test", host: "test" })).status).toBe(200);
  });

  it("非法 JSON → 400 + Parse error", async () => {
    const { token } = await scene();
    const res = await rpc("{not json", token);
    expect(res.status).toBe(400);
    expect(res.body?.error?.code).toBe(-32700);
  });

  it("批量数组 / 缺 method → 400 + Invalid Request", async () => {
    const { token } = await scene();
    const batch = await rpc([callReq("project__list")], token);
    expect(batch.status).toBe(400);
    expect(batch.body?.error?.code).toBe(-32600);

    const noMethod = await rpc({ jsonrpc: "2.0", id: 1 }, token);
    expect(noMethod.status).toBe(400);
    expect(noMethod.body?.error?.code).toBe(-32600);
  });

  it("未实现的方法（如 sampling/createMessage）→ -32601；不支持的协议版本头 → 400", async () => {
    const { token } = await scene();
    const unknown = await rpc({ jsonrpc: "2.0", id: 7, method: "sampling/createMessage" }, token);
    expect(unknown.status).toBe(200);
    expect(unknown.body?.error?.code).toBe(-32601);
    expect(unknown.body?.id).toBe(7);

    const badVersion = await rpc(callReq("project__list"), token, {
      "mcp-protocol-version": "1999-01-01",
    });
    expect(badVersion.status).toBe(400);
  });

  it("通知（无 id）→ 202 空响应体，且不执行工具", async () => {
    const { token, project } = await scene();
    const res = await mcpRoute(
      mcpRequest(
        {
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name: "task__create", arguments: { projectId: project.id, title: "偷偷建" } },
        },
        token,
      ),
    );
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
    expect(await proposalsFor(project.id)).toHaveLength(0);
  });

  it("initialize / ping / tools/list / resources/list 的 JSON-RPC 通知 → 一律 202 空响应", async () => {
    const { token } = await scene();
    for (const body of [
      {
        jsonrpc: "2.0",
        method: "initialize",
        params: { protocolVersion: "2025-06-18", clientInfo: { name: "notify", version: "1" } },
      },
      { jsonrpc: "2.0", method: "ping" },
      { jsonrpc: "2.0", method: "tools/list" },
      { jsonrpc: "2.0", method: "resources/list" },
    ]) {
      const res = await mcpRoute(mcpRequest(body, token));
      expect(res.status, body.method).toBe(202);
      expect(await res.text(), body.method).toBe("");
    }
  });

  it("GET → 405；DELETE 需令牌且幂等", async () => {
    expect((await GET()).status).toBe(405);
    const anonymous = new Request("http://test/api/mcp", { method: "DELETE" });
    expect((await DELETE(anonymous)).status).toBe(401);

    const { token } = await scene();
    const res = await DELETE(
      new Request("http://test/api/mcp", {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}`, "mcp-session-id": "not-a-session" },
      }),
    );
    expect(res.status).toBe(200);
  });
});

describe("initialize", () => {
  it("回显客户端请求的协议版本，并给出 serverInfo / capabilities / instructions", async () => {
    const { token } = await scene();
    const res = await rpc(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0" },
        },
      },
      token,
    );
    expect(res.status).toBe(200);
    const result = res.body?.result as Record<string, unknown>;
    expect(result.protocolVersion).toBe("2025-03-26");
    expect(result.serverInfo).toMatchObject({ name: "agilecampus" });
    // 对外声明三类能力，且都不支持服务端推送变更
    expect(result.capabilities).toEqual({
      tools: { listChanged: false },
      resources: { subscribe: false, listChanged: false },
      prompts: { listChanged: false },
    });
    expect(String(result.instructions)).toContain("幽灵审阅");
    // 网关无状态：不签发会话
    expect(res.headers.get("mcp-session-id")).toBeNull();
  });

  it("客户端请求不支持的版本 → 回服务端最新支持的版本", async () => {
    const { token } = await scene();
    const res = await rpc(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } },
      token,
    );
    const result = res.body?.result as { protocolVersion: string };
    expect(result.protocolVersion).toBe("2025-06-18");
  });

  it("握手请求预先带不支持的协议版本头 → 不拒绝，仍按请求体协商", async () => {
    const { token } = await scene();
    const res = await rpc(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", clientInfo: { name: "eager-client", version: "1" } },
      },
      token,
      { "mcp-protocol-version": "2025-11-25" },
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ result: { protocolVersion: "2025-06-18" } });
    // 握手之后同一个版本头照旧拦下
    const after = await rpc(callReq("project__list"), token, { "mcp-protocol-version": "2025-11-25" });
    expect(after.status).toBe(400);
  });

  it("ping → {}", async () => {
    const { token } = await scene();
    const res = await rpc({ jsonrpc: "2.0", id: 2, method: "ping" }, token);
    expect(res.body?.result).toEqual({});
  });

  it("提案来源名是「<令牌名称> via MCP」，与客户端报的名字无关", async () => {
    const { owner, project } = await scene();
    const { token } = await createApiToken(owner.id, "我的 Claude Code");
    await rpc(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", clientInfo: { name: "cursor-vscode", version: "9.0" } },
      },
      token,
    );

    const called = await rpc(
      callReq("task__create", { projectId: project.id, title: "来源名测试" }),
      token,
      // 客户端若带了会话头也只会被忽略
      { "mcp-session-id": "not-a-session" },
    );
    expect(proposalOf(called.body!).agentLabel).toBe("我的 Claude Code via MCP");
  });
});

describe("tools/list", () => {
  it("默认（幽灵审阅）令牌：可转提案的写工具可见并注明不落库，高危与其余写工具不出现", async () => {
    const { token } = await scene();
    const tools = await toolsOf(token);
    const names = tools.map((t) => t.name);

    expect(names).toEqual(
      expect.arrayContaining([
        "task__create",
        "task__update",
        "task__complete",
        "task__list",
        "project__list",
        "team__resource__end",
      ]),
    );
    expect(names).not.toContain("task__delete");
    expect(names).not.toContain("team__dissolve");
    expect(names).not.toContain("team__create");

    const create = tools.find((t) => t.name === "task__create")!;
    expect(create.description).toContain("幽灵审阅");
    expect(create.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    });
    expect(create.inputSchema.type).toBe("object");
    expect(create.inputSchema.required).toEqual(expect.arrayContaining(["projectId", "title"]));
    expect(Object.keys(create.inputSchema.properties as object)).toEqual(
      expect.arrayContaining(["projectId", "title", "assigneeId", "dueDate", "priority"]),
    );

    expect(tools.find((t) => t.name === "project__list")!.annotations.readOnlyHint).toBe(true);
  });

  it("幽灵工具的入参 schema 里列出可选的 _meta；直写与只读工具没有", async () => {
    const { token } = await scene();
    const tools = await toolsOf(token);

    const create = tools.find((t) => t.name === "task__create")!;
    const properties = create.inputSchema.properties as Record<string, { properties?: object }>;
    expect(properties._meta).toMatchObject({
      type: "object",
      properties: { reason: expect.any(Object), projectId: expect.any(Object), groupId: expect.any(Object) },
    });
    expect(create.inputSchema.required as string[]).not.toContain("_meta");
    // 只读工具不转提案，不需要 _meta
    expect(tools.find((t) => t.name === "task__list")!.inputSchema.properties).not.toHaveProperty("_meta");

    // 给幽灵工具加 _meta 不能污染缓存里的基础 schema：同一个动作在直接写入令牌下没有 _meta
    const direct = listMcpTools({ executionMode: "direct", scopes: [...TOKEN_SCOPES] });
    expect(direct.find((t) => t.name === "task__create")!.inputSchema.properties).not.toHaveProperty("_meta");
    expect(inputSchemaFor("task.create")).not.toHaveProperty("properties._meta");
  });

  it("工具名与平台动作一一对应，且都是合法的 MCP 工具名", async () => {
    const actions = listPlatformActions().map((a) => a.action);
    const tools = listMcpTools({ executionMode: "direct", scopes: TOKEN_SCOPES });
    expect(listCatalog()).toHaveLength(actions.length);
    expect(tools).toHaveLength(actions.length);
    expect(new Set(tools.map((t) => t.name)).size).toBe(actions.length);
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-zA-Z0-9_-]+$/);
      expect(tool.inputSchema.type).toBe("object");
      expect(toolNameToAction(tool.name)).toBeTruthy();
    }
    expect(toolNameToAction("task__create")).toBe("task.create");
    expect(toolNameToAction("task.create")).toBeUndefined();
  });

  it("直接写入 + 高危权限域的令牌：高危工具可见并标注 destructiveHint", async () => {
    const { token } = await scene({ executionMode: "direct", scopes: [...TOKEN_SCOPES] });
    const tools = await toolsOf(token);
    const del = tools.find((t) => t.name === "task__delete")!;
    expect(del.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.find((t) => t.name === "team__create")).toBeTruthy();
  });

  it("只读令牌只看得到只读工具", async () => {
    const { token } = await scene({ executionMode: "direct", scopes: ["read"] });
    const tools = await toolsOf(token);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((t) => t.annotations.readOnlyHint === true)).toBe(true);
  });
});

describe("tools/call：只读动作直接执行", () => {
  it("project__list 返回我的项目", async () => {
    const { token, project } = await scene();
    const res = await rpc(callReq("project__list"), token);
    const result = toolResultOf(res.body!);
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: project.id, name: "赤壁演习" })]),
    );
  });

  it("task__list 按 projectId 列任务，结果带结构化内容", async () => {
    const { token, project, task } = await scene();
    const res = await rpc(callReq("task__list", { projectId: project.id }), token);
    const structured = toolResultOf(res.body!).structuredContent as { tasks: Array<{ id: string }> };
    expect(structured.tasks.map((t) => t.id)).toEqual([task.id]);
  });

  it("业务错误以 isError 结果返回，不升级成协议错误", async () => {
    const { token } = await scene();
    const res = await rpc(callReq("task__get", { taskId: "00000000-0000-4000-8000-00000000dead" }), token);
    expect(res.body?.error).toBeUndefined();
    expect(toolResultOf(res.body!).isError).toBe(true);
    expect(resultText(res.body!)).toContain("任务不存在");
  });
});

describe("tools/call：幽灵审阅令牌（默认）", () => {
  it("task__create 只生成待审提案，任务没有落库", async () => {
    const { token, project } = await scene();
    const res = await rpc(
      callReq("task__create", { projectId: project.id, title: "撰写调研问卷", dueDate: "2026-12-20" }),
      token,
    );
    const result = toolResultOf(res.body!);
    const proposal = proposalOf(res.body!);

    expect(result.isError).toBeUndefined();
    // 幽灵回执：顶层就是 applied / proposalId / status，完整提案随附
    expect(result.structuredContent).toMatchObject({
      applied: false,
      mode: "ghost_review",
      proposalId: proposal.id,
      status: "pending",
    });
    expect(resultText(res.body!)).toContain("尚未写入");
    expect(resultText(res.body!)).toContain(proposal.id);
    expect(proposal).toMatchObject({
      projectId: project.id,
      source: "mcp_external",
      status: "pending",
      agentLabel: "测试令牌 via MCP",
      triggerEvent: "mcp.task.create",
      panguAuditStatus: "pending",
    });
    expect(proposal.operations).toEqual([
      expect.objectContaining({ kind: "create_task", title: "撰写调研问卷", dueDate: "2026-12-20" }),
    ]);

    const listed = await rpc(callReq("task__list", { projectId: project.id }), token);
    const tasks = (toolResultOf(listed.body!).structuredContent as { tasks: Array<{ title: string }> })
      .tasks;
    expect(tasks.map((t) => t.title)).toEqual(["调研"]);
    expect(await proposalsFor(project.id)).toHaveLength(1);
  });

  it("task__update 生成带 before 快照与乐观锁基线的修改提案，任务原样", async () => {
    const { owner, student, token, project, task } = await scene();
    const res = await rpc(
      callReq("task__update", { taskId: task.id, dueDate: "2026-12-20", priority: "high" }),
      token,
    );
    const proposal = proposalOf(res.body!);

    expect(proposal.projectId).toBe(project.id);
    expect(proposal.title).toBe("修改任务「调研」");
    expect(proposal.triggerTaskId).toBe(task.id);
    expect(proposal.operations[0]).toMatchObject({
      kind: "update_task",
      taskId: task.id,
      taskTitle: "调研",
      before: { status: "todo", dueDate: null, priority: "medium", assigneeId: student.id },
      patch: { dueDate: "2026-12-20", priority: "high" },
    });
    // 与 commit.ts 同一口径：基线 = 任务 updatedAt 的 ISO 串
    expect((proposal.operations[0] as { expectedUpdatedAt: string }).expectedUpdatedAt).toBe(
      task.updatedAt.toISOString(),
    );
    expect(await getTaskDetail(owner.id, task.id)).toMatchObject({ priority: "medium", dueDate: null });
  });

  it("task__complete 生成完成申请，任务状态不变", async () => {
    const { owner, token, task } = await scene();
    const res = await rpc(
      callReq("task__complete", { taskId: task.id, completionNote: "已完成 12 份问卷" }, { reason: "实验指标已达标" }),
      token,
    );
    const proposal = proposalOf(res.body!);
    expect(proposal.title).toBe("提交「调研」完成申请");
    expect(proposal.reasoning).toBe("实验指标已达标");
    expect(proposal.operations[0]).toMatchObject({
      kind: "update_task",
      patch: { status: "done", completionNote: "已完成 12 份问卷" },
    });
    expect((await getTaskDetail(owner.id, task.id)).status).toBe("todo");
  });

  it("_meta 里夹带的 agentLabel 不起作用：来源名始终取令牌名称", async () => {
    const { token, project } = await scene();
    const res = await rpc(
      callReq("task__create", { projectId: project.id, title: "x" }, { agentLabel: "Cursor via MCP" }),
      token,
    );
    expect(proposalOf(res.body!).agentLabel).toBe("测试令牌 via MCP");
  });

  it("拟稿前预检：负责人不是团队成员 → isError，不落提案", async () => {
    const { token, project, outsider } = await scene();
    const res = await rpc(
      callReq("task__create", { projectId: project.id, title: "x", assigneeId: outsider.id }),
      token,
    );
    expect(toolResultOf(res.body!).isError).toBe(true);
    expect(resultText(res.body!)).toContain("负责人不是团队成员");
    expect(await proposalsFor(project.id)).toHaveLength(0);
  });

  it("越权：非团队成员持令牌调写工具 → isError，不落提案", async () => {
    const { outsiderToken, project } = await scene();
    const res = await rpc(callReq("task__create", { projectId: project.id, title: "x" }), outsiderToken);
    expect(toolResultOf(res.body!).isError).toBe(true);
    expect(resultText(res.body!)).toContain("没有权限");
    expect(await proposalsFor(project.id)).toHaveLength(0);
  });

  it("只读角色（teacher）不能借幽灵提案绕过写权限", async () => {
    const { team, project } = await scene();
    const teacher = await makeUser("teacher", "teacher");
    await joinTeam(teacher.id, team.inviteCode);
    expect((await getTeamForMember(teacher.id, team.id))?.role).toBe("teacher");
    const { token } = await createApiToken(teacher.id, "教师令牌");

    const res = await rpc(callReq("task__create", { projectId: project.id, title: "教师提案" }), token);
    expect(toolResultOf(res.body!).isError).toBe(true);
    expect(resultText(res.body!)).toContain("没有权限");
    expect(await proposalsFor(project.id)).toHaveLength(0);
  });

  it("结束资源占用转成提案，占用仍是进行中", async () => {
    const { owner, token, project, team } = await scene();
    const created = (await runPlatformAction(owner.id, "team.resource.create", {
      teamId: team.id,
      resourceName: "GPU-01",
      purpose: "训练模型",
      startTime: "2026-12-13T10:00:00Z",
    })) as { applied: boolean; usage: { id: string } };
    expect(created.applied).toBe(true);

    const res = await rpc(callReq("team__resource__end", { usageId: created.usage.id }), token);
    const proposal = proposalOf(res.body!);
    expect(proposal.operations[0]).toMatchObject({
      kind: "end_resource",
      usageId: created.usage.id,
      resourceName: "GPU-01",
    });
    // 占用挂在团队下，没指定项目时兜底挂到该团队最近的进行中项目
    expect(proposal.projectId).toBe(project.id);
    expect(proposal.triggerEvent).toBe("mcp.team.resource.end");

    const listed = await runPlatformAction(owner.id, "team.resource.list", { teamId: team.id }) as {
      usages: Array<{ id: string; endTime: Date | null }>;
    };
    expect(listed.usages.find((u) => u.id === created.usage.id)?.endTime).toBeNull();
  });
});

// MCP 客户端（Claude Code、Cursor）里模型只能填工具的 arguments，填不了 JSON-RPC 的 params._meta，
// 所以动机与归属也要能从入参里来。
describe("tools/call：入参里的 _meta", () => {
  it("arguments._meta.reason 成为提案的动机", async () => {
    const { token, task } = await scene();
    const res = await rpc(
      callReq("task__complete", {
        taskId: task.id,
        completionNote: "Top-1 精度 92.4%",
        _meta: { reason: "实验指标已达标，申请标记完成" },
      }),
      token,
    );
    expect(proposalOf(res.body!).reasoning).toBe("实验指标已达标，申请标记完成");
  });

  it("入参里的 _meta 夹带未知字段（如 agentLabel）→ -32602，不落提案", async () => {
    const { token, project } = await scene();
    const res = await rpc(
      callReq("task__create", { projectId: project.id, title: "x", _meta: { agentLabel: "导师" } }),
      token,
    );
    expect(res.body?.error).toMatchObject({ code: -32602 });
    expect(res.body?.error?.message).toContain("arguments._meta");
    expect(await proposalsFor(project.id)).toHaveLength(0);
  });

  it("工具入参里的未知字段 → isError，不再静默剥离", async () => {
    const { token, project } = await scene();
    const list = await rpc(callReq("task__list", { projectId: project.id, zzz: true }), token);
    expect(toolResultOf(list.body!).isError).toBe(true);
    expect(resultText(list.body!)).toContain("未知字段");
    expect(resultText(list.body!)).toContain("zzz");

    const create = await rpc(
      callReq("task__create", { projectId: project.id, title: "x", due_date: "2026-12-31" }),
      token,
    );
    expect(toolResultOf(create.body!).isError).toBe(true);
    expect(resultText(create.body!)).toContain("未知字段");
    expect(resultText(create.body!)).toContain("due_date");
    expect(await proposalsFor(project.id)).toHaveLength(0);
  });

  it("两处都带时以 params._meta 为准", async () => {
    const { token, project } = await scene();
    const res = await rpc(
      callReq(
        "task__create",
        { projectId: project.id, title: "x", _meta: { reason: "模型说的" } },
        { reason: "持令牌的程序说的" },
      ),
      token,
    );
    expect(proposalOf(res.body!).reasoning).toBe("持令牌的程序说的");
  });

  it("arguments._meta 不合法 → -32602，不落提案", async () => {
    const { token, project } = await scene();
    const res = await rpc(
      callReq("task__create", { projectId: project.id, title: "x", _meta: { reason: 123 } }),
      token,
    );
    expect(res.body?.error).toMatchObject({ code: -32602 });
    expect(res.body?.error?.message).toContain("arguments._meta");
    expect(await proposalsFor(project.id)).toHaveLength(0);
  });

  it("只读工具入参里的 _meta 被忽略，照常执行", async () => {
    const { token, project } = await scene();
    const res = await rpc(callReq("task__list", { projectId: project.id, _meta: { reason: "随便" } }), token);
    expect(toolResultOf(res.body!).isError).toBeUndefined();
  });

  it("team__resource__end 用 arguments._meta.projectId 指定提案归属的项目", async () => {
    const { owner, token, team } = await scene();
    const created = (await runPlatformAction(owner.id, "team.resource.create", {
      teamId: team.id,
      resourceName: "GPU-01",
      purpose: "训练模型",
      startTime: "2026-12-13T10:00:00Z",
    })) as { usage: { id: string } };

    // 这两个项目比 scene 里的「赤壁演习」后建，不指定归属时兜底会挂到最近创建的那个
    const earlier = await createProject(owner.id, team.id, { name: "先建的项目" });
    const latest = await createProject(owner.id, team.id, { name: "后建的项目" });

    const explicit = await rpc(
      callReq("team__resource__end", { usageId: created.usage.id, _meta: { projectId: earlier.id } }),
      token,
    );
    expect(proposalOf(explicit.body!).projectId).toBe(earlier.id);

    const fallback = await rpc(callReq("team__resource__end", { usageId: created.usage.id }), token);
    expect(proposalOf(fallback.body!).projectId).toBe(latest.id);
  });
});

describe("tools/call：直接写入令牌", () => {
  it("写动作立即落库，不产生提案", async () => {
    const { owner, token, project } = await scene({ executionMode: "direct" });
    const res = await rpc(callReq("task__create", { projectId: project.id, title: "直写的任务" }), token);
    const result = toolResultOf(res.body!);
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).not.toHaveProperty("applied");
    const created = result.structuredContent as { id: string; status: string };
    expect(created.status).toBe("todo");
    expect(await proposalsFor(project.id)).toHaveLength(0);

    const done = await rpc(callReq("task__complete", { taskId: created.id, completionNote: "完成" }), token);
    expect(done.body?.error).toBeUndefined();
    expect((await getTaskDetail(owner.id, created.id)).status).toBe("done");
  });

  it("默认权限域不含高危：删除类动作被挡，任务还在", async () => {
    const { owner, token, task } = await scene({ executionMode: "direct" });
    const res = await rpc(callReq("task__delete", { taskId: task.id }), token);
    expect(toolResultOf(res.body!).isError).toBe(true);
    expect(resultText(res.body!)).toContain("高危操作");
    expect((await getTaskDetail(owner.id, task.id)).title).toBe("调研");
  });

  it("勾选高危权限域后：删除类动作立即执行", async () => {
    const { owner, token, task } = await scene({ executionMode: "direct", scopes: [...TOKEN_SCOPES] });
    const res = await rpc(callReq("task__delete", { taskId: task.id }), token);
    expect(toolResultOf(res.body!).isError).toBeUndefined();
    await expect(getTaskDetail(owner.id, task.id)).rejects.toThrow("任务不存在");
  });

  it("幽灵审阅令牌即使勾了高危权限域，删除类动作仍不执行", async () => {
    const { owner, token, task } = await scene({ scopes: [...TOKEN_SCOPES] });
    const res = await rpc(callReq("task__delete", { taskId: task.id }), token);
    expect(toolResultOf(res.body!).isError).toBe(true);
    expect(resultText(res.body!)).toContain("高危动作在幽灵审阅令牌下永不执行");
    expect((await getTaskDetail(owner.id, task.id)).title).toBe("调研");
  });
});

describe("tools/call：治理与参数", () => {
  it("令牌缺权限域：isError 并指明缺哪个域", async () => {
    const { token, project } = await scene({ executionMode: "direct", scopes: ["read"] });
    const res = await rpc(callReq("task__create", { projectId: project.id, title: "x" }), token);
    expect(toolResultOf(res.body!).isError).toBe(true);
    expect(resultText(res.body!)).toContain("任务写入");
    expect(resultText(res.body!)).toContain("task:write");
  });

  it("幽灵审阅令牌调不了无法转提案的写动作（即便权限域够）", async () => {
    const { token, task } = await scene();
    const res = await rpc(
      callReq("task__comment__create", { taskId: task.id, content: "留言" }),
      token,
    );
    expect(toolResultOf(res.body!).isError).toBe(true);
    expect(resultText(res.body!)).toContain("无法转成待审提案");
  });

  it("契约没单列权限域的写动作（如建团队）按高危处理：默认令牌缺该权限域", async () => {
    const { token } = await scene();
    const res = await rpc(callReq("team__create", { name: "新团队" }), token);
    expect(toolResultOf(res.body!).isError).toBe(true);
    expect(resultText(res.body!)).toContain("高危操作");
  });

  it("未知工具 → JSON-RPC -32602", async () => {
    const { token } = await scene();
    const res = await rpc(callReq("task__explode", {}), token);
    expect(res.body?.error?.code).toBe(-32602);
    expect(res.body?.error?.message).toContain("未知工具");
  });

  it("参数不合法 → isError 并带字段说明", async () => {
    const { token } = await scene();
    const res = await rpc(callReq("task__create", { projectId: "not-a-uuid", title: "x" }), token);
    expect(toolResultOf(res.body!).isError).toBe(true);
    expect(resultText(res.body!)).toContain("参数无效");
  });

  it("_meta.projectId 不是 UUID → -32602", async () => {
    const { token, project } = await scene();
    const res = await rpc(
      callReq("task__create", { projectId: project.id, title: "x" }, { projectId: "oops" }),
      token,
    );
    expect(res.body?.error?.code).toBe(-32602);
    expect(await proposalsFor(project.id)).toHaveLength(0);
  });
});

// P1：除工具外开放的两类只读内容——项目快照（resources）与内置工作流（prompts）。
describe("resources / prompts", () => {
  function readAs<T>(body: RpcBody) {
    return body.result as T;
  }

  it("resources/list 列出我能访问的项目快照，且只列真实存在的 SKILL.md", async () => {
    const { owner, token, project, team, outsiderToken } = await scene();
    const snapshotResource = {
      uri: `agilecampus://project/${project.id}`,
      name: "赤壁演习",
      description: expect.stringContaining(team.name),
      mimeType: "application/json",
    };
    const skillResource = {
      uri: `agilecampus://project/${project.id}/skill.md`,
      name: "赤壁演习 SKILL.md",
      description: `项目 SKILL.md · ${team.name} · 只读`,
      mimeType: "text/markdown",
    };

    const before = await rpc({ jsonrpc: "2.0", id: 1, method: "resources/list" }, token);
    expect(readAs<{ resources: unknown[] }>(before.body!).resources).toEqual([snapshotResource]);

    await ensureProjectSkillFile(project.id, owner.id);
    const res = await rpc({ jsonrpc: "2.0", id: 1, method: "resources/list" }, token);
    expect(readAs<{ resources: unknown[] }>(res.body!).resources).toEqual([
      snapshotResource,
      skillResource,
    ]);
    // 外人不在这个团队：列表为空
    const outside = await rpc({ jsonrpc: "2.0", id: 1, method: "resources/list" }, outsiderToken);
    expect(readAs<{ resources: unknown[] }>(outside.body!).resources).toEqual([]);
  });

  it("resources/read 返回项目快照：进度、里程碑、未完成任务与提示词依赖的字段", async () => {
    const { owner, student, token, project, task } = await scene();
    await createMilestone(owner.id, project.id, { title: "中期答辩", targetDate: "2026-12-31" });
    const finished = await createTask(owner.id, project.id, { title: "已完成的活", dueDate: "2026-12-10" });
    await runPlatformAction(owner.id, "task.complete", { taskId: finished.id, completionNote: "做完了" });

    const uri = `agilecampus://project/${project.id}`;
    const res = await rpc({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } }, token);
    const contents = readAs<{ contents: Array<{ uri: string; mimeType: string; text: string }> }>(
      res.body!,
    ).contents;
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri, mimeType: "application/json" });

    const snapshot = JSON.parse(contents[0].text);
    expect(snapshot.project).toMatchObject({ id: project.id, name: "赤壁演习", status: "active" });
    expect(snapshot).toMatchObject({ myRole: "admin", taskTotal: 2, byStatus: { todo: 1, doing: 0, done: 1 } });
    expect(snapshot.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof snapshot.timezone).toBe("string");
    expect(snapshot.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: owner.id, name: "owner", role: "admin" }),
        expect.objectContaining({ id: student.id, name: "student" }),
      ]),
    );
    expect(snapshot.myProjects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: project.id, name: "赤壁演习", status: "active" }),
      ]),
    );
    expect(snapshot.milestones).toEqual([
      expect.objectContaining({ title: "中期答辩", targetDate: "2026-12-31" }),
    ]);
    // 已完成的任务不进未完成清单
    expect(snapshot.openTasks).toEqual([expect.objectContaining({ id: task.id, title: "调研" })]);
    expect(typeof snapshot.generatedAt).toBe("string");
  });

  it("resources/read：无权与不存在回同一句话；URI 不合法另报", async () => {
    const { outsiderToken, project } = await scene();
    const read = (uri: string) =>
      rpc({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } }, outsiderToken);

    const denied = await read(`agilecampus://project/${project.id}`);
    const missing = await read("agilecampus://project/00000000-0000-4000-8000-00000000dead");
    expect(denied.body?.error).toMatchObject({ code: -32602, message: "无权读取该项目，或项目不存在" });
    expect(missing.body?.error?.message).toBe("无权读取该项目，或项目不存在");

    for (const uri of ["https://example.com/x", "agilecampus://task/abc", "agilecampus://project/../../etc"]) {
      const bad = await read(uri);
      expect(bad.body?.error).toMatchObject({ code: -32602 });
      expect(bad.body?.error?.message).toContain("资源 URI 无效");
    }
  });

  it("prompts/list 列出内置工作流；prompts/get 返回带工具映射说明的正文", async () => {
    const { token } = await scene();
    const list = await rpc({ jsonrpc: "2.0", id: 1, method: "prompts/list" }, token);
    const prompts = readAs<{ prompts: Array<{ name: string; description: string }> }>(list.body!).prompts;
    expect(prompts.map((p) => p.name)).toEqual([
      "weekly-report",
      "task-breakdown",
      "risk-scan",
      "meeting-minutes",
      "project-retro",
    ]);
    for (const prompt of prompts) {
      expect(prompt.name).toMatch(/^[a-zA-Z0-9_-]{1,128}$/);
      expect(prompt.description.length).toBeGreaterThan(0);
    }

    const got = await rpc(
      { jsonrpc: "2.0", id: 2, method: "prompts/get", params: { name: "weekly-report" } },
      token,
    );
    const result = readAs<{ description: string; messages: Array<{ role: string; content: { type: string; text: string } }> }>(
      got.body!,
    );
    expect(result.description).toContain("周报");
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({ role: "user", content: { type: "text" } });
    // 正文 = 站内工具到 MCP 工具的映射说明 + 工作流原文
    expect(result.messages[0].content.text).toContain("task__list");
    expect(result.messages[0].content.text).toContain("项目周报");
    expect(result.messages[0].content.text).toContain("edit_task_links");
    expect(result.messages[0].content.text).toContain("find_contact");
    expect(result.messages[0].content.text).toContain("task__get");

    const unknown = await rpc(
      { jsonrpc: "2.0", id: 3, method: "prompts/get", params: { name: "no-such-prompt" } },
      token,
    );
    expect(unknown.body?.error).toMatchObject({ code: -32602 });
    expect(unknown.body?.error?.message).toContain("no-such-prompt");

    const badArgs = await rpc(
      { jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: "weekly-report", arguments: "oops" } },
      token,
    );
    expect(badArgs.body?.error).toMatchObject({ code: -32602 });
    expect(badArgs.body?.error?.message).toContain("prompts/get");
  });

  it("令牌没有 read 权限域 → resources / prompts 一律拒绝", async () => {
    const { token, project } = await scene({ scopes: ["task:write"] });
    const calls = [
      { method: "resources/list", params: undefined },
      { method: "resources/read", params: { uri: `agilecampus://project/${project.id}` } },
      { method: "prompts/list", params: undefined },
      { method: "prompts/get", params: { name: "weekly-report" } },
    ];
    for (const { method, params } of calls) {
      const res = await rpc({ jsonrpc: "2.0", id: 1, method, ...(params && { params }) }, token);
      expect(res.body?.error?.message, method).toContain("读取");
    }
  });
});

describe("附件/资源库下载与项目 SKILL（只读动作与资源）", () => {
  function streamOf(data: string | Buffer) {
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    });
  }

  async function seedTaskAttachment(
    ownerId: string,
    taskId: string,
    filename: string,
    mimeType: string,
    content: string | Buffer,
  ) {
    const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const res = await runPlatformAction(ownerId, "task.attachment.upload", {
      taskId,
      filename,
      mimeType,
      contentBase64: bytes.toString("base64"),
    });
    return (res as { id: string }).id;
  }

  async function seedLibraryFile(
    ownerId: string,
    filename: string,
    mimeType: string,
    content: string | Buffer,
  ) {
    const res = await uploadToLibrary(
      ownerId,
      { kind: "personal", userId: ownerId },
      { folderId: null, filename, mimeType, stream: streamOf(content) },
    );
    return res.itemId;
  }

  it("task__attachment__list 列元数据、download 小文本直出原文", async () => {
    const { owner, token, task } = await scene();
    const id = await seedTaskAttachment(owner.id, task.id, "notes.md", "text/markdown", "# 规范\n正文内容");

    const listRes = await rpc(callReq("task__attachment__list", { taskId: task.id }), token);
    const listData = toolResultOf(listRes.body!).structuredContent!;
    expect(listData.attachments).toEqual([
      expect.objectContaining({ attachmentId: id, filename: "notes.md" }),
    ]);

    const dl = await rpc(callReq("task__attachment__download", { attachmentId: id }), token);
    const data = toolResultOf(dl.body!).structuredContent!;
    expect(data).toMatchObject({ kind: "text", attachmentId: id, filename: "notes.md" });
    expect(data.text as string).toContain("正文内容");
  });

  it("二进制与超限文本降级为 Bearer 下载链接（不截断冒充全文）", async () => {
    const { owner, token, task } = await scene();
    const binId = await seedTaskAttachment(
      owner.id,
      task.id,
      "raw.bin",
      "application/octet-stream",
      Buffer.from([0, 1, 2, 255]),
    );
    const bin = await rpc(callReq("task__attachment__download", { attachmentId: binId }), token);
    const binData = toolResultOf(bin.body!).structuredContent!;
    expect(binData).toMatchObject({ kind: "download", attachmentId: binId });
    expect(binData.downloadUrl).toBe(`http://test/api/agent/attachments/${binId}`);
    expect(binData.auth as string).toContain("Bearer");

    const bigId = await seedTaskAttachment(
      owner.id,
      task.id,
      "big.txt",
      "text/plain",
      "a".repeat(300 * 1024),
    );
    const big = await rpc(callReq("task__attachment__download", { attachmentId: bigId }), token);
    const bigData = toolResultOf(big.body!).structuredContent!;
    expect(bigData.kind).toBe("download");
    expect(bigData.text).toBeUndefined();
  });

  it("无 read 权限域看不到新只读工具且调用被拒；外人令牌下载他人附件被拒", async () => {
    const { owner, token, outsiderToken, task } = await scene({ scopes: ["task:write"] });
    const tools = await toolsOf(token);
    expect(tools.map((t) => t.name)).not.toContain("task__attachment__download");
    expect(tools.map((t) => t.name)).not.toContain("project__skill__read");

    const id = await seedTaskAttachment(owner.id, task.id, "notes.txt", "text/plain", "内容");
    const denied = await rpc(callReq("task__attachment__download", { attachmentId: id }), token);
    expect(toolResultOf(denied.body!).isError).toBe(true);
    expect(resultText(denied.body!)).toContain("权限域");

    const outside = await rpc(callReq("task__attachment__download", { attachmentId: id }), outsiderToken);
    expect(toolResultOf(outside.body!).isError).toBe(true);
  });

  it("library__item__download：文本直出、PDF 走链接、跨库外人被拒", async () => {
    const { owner, token, outsiderToken } = await scene();
    const txtId = await seedLibraryFile(owner.id, "说明.md", "text/markdown", "# 说明\n正文");
    const txt = await rpc(callReq("library__item__download", { itemId: txtId }), token);
    const txtData = toolResultOf(txt.body!).structuredContent!;
    expect(txtData).toMatchObject({ kind: "text", itemId: txtId });
    expect(txtData.text as string).toContain("正文");

    const pdfId = await seedLibraryFile(owner.id, "报告.pdf", "application/pdf", Buffer.from("%PDF-fake"));
    const pdf = await rpc(callReq("library__item__download", { itemId: pdfId }), token);
    const pdfData = toolResultOf(pdf.body!).structuredContent!;
    expect(pdfData).toMatchObject({ kind: "download", itemId: pdfId });
    expect(pdfData.downloadUrl).toBe(`http://test/api/agent/library/items/${pdfId}/content`);

    const outside = await rpc(callReq("library__item__download", { itemId: txtId }), outsiderToken);
    expect(toolResultOf(outside.body!).isError).toBe(true);
  });

  it("project__skill__read 按 projectId 直达；无文件不建、超限只回下载信息", async () => {
    const { owner, token, team, project } = await scene();
    const before = await readProjectSkillFileForAgent(owner.id, project.id);
    expect(before).toMatchObject({ found: false });

    const ensured = await ensureProjectSkillFile(project.id, owner.id);
    const res = await rpc(callReq("project__skill__read", { projectId: project.id }), token);
    const data = toolResultOf(res.body!).structuredContent!;
    expect(data).toMatchObject({ found: true, oversize: false, projectId: project.id });
    expect(data.content as string).toContain("## 项目规范");

    // 同名同夹再上传一版 600KiB 正文：直出停用、只回下载信息，绝不截断
    await uploadToLibrary(
      owner.id,
      { kind: "team", teamId: team.id },
      {
        folderId: ensured.folderId,
        filename: ensured.item.filename,
        mimeType: "text/markdown",
        stream: streamOf("s".repeat(600 * 1024)),
      },
    );
    const big = await rpc(callReq("project__skill__read", { projectId: project.id }), token);
    const bigData = toolResultOf(big.body!).structuredContent!;
    expect(bigData).toMatchObject({ found: true, oversize: true, itemId: ensured.item.id });
    expect(bigData.content).toBeUndefined();
    expect(bigData.downloadUrl).toBe(
      `http://test/api/agent/library/items/${ensured.item.id}/content`,
    );
  });

  it("resources/read skill.md 与 templates/list；无权回同一句话", async () => {
    const { owner, token, outsiderToken, project } = await scene();
    await ensureProjectSkillFile(project.id, owner.id);

    const templates = await rpc(
      { jsonrpc: "2.0", id: 1, method: "resources/templates/list" },
      token,
    );
    const tpls = (templates.body!.result as {
      resourceTemplates: Array<{ uriTemplate: string; mimeType: string }>;
    }).resourceTemplates;
    expect(tpls).toEqual([
      expect.objectContaining({
        uriTemplate: "agilecampus://project/{projectId}/skill.md",
        mimeType: "text/markdown",
      }),
    ]);

    const uri = `agilecampus://project/${project.id}/skill.md`;
    const res = await rpc({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } }, token);
    const contents = (
      res.body!.result as { contents: Array<{ uri: string; mimeType: string; text: string }> }
    ).contents;
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri, mimeType: "text/markdown" });
    expect(contents[0].text).toContain("## 项目规范");

    const denied = await rpc(
      { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } },
      outsiderToken,
    );
    expect(denied.body?.error).toMatchObject({
      code: -32602,
      message: "无权读取该项目，或项目不存在",
    });
  });
});

describe("消息只读工具与 UUID 归一", () => {
  it("message.dm.read / message.group.read 不改变未读与联系人；open 动作需要写权限", async () => {
    const { owner, student } = await scene();
    const { token: readToken } = await createApiToken(owner.id, "只读令牌", {
      executionMode: "direct",
      scopes: ["read"],
    });
    const tools = await toolsOf(readToken);
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["message__dm__read", "message__group__read"]),
    );
    expect(tools.map((t) => t.name)).not.toContain("message__dm__open");
    expect(tools.map((t) => t.name)).not.toContain("message__group__open");

    // 私信：只读查看后未读保持未读，且不会自动建联系人
    await sendDm(student.id, owner.id, { content: "未读消息" });
    const peer3 = await makeUser("peer3");
    const dmRead = await rpc(callReq("message__dm__read", { peerId: student.id }), readToken);
    expect(toolResultOf(dmRead.body!).isError).toBeUndefined();
    const [dmRow] = await db
      .select({ readAt: dmMessages.readAt })
      .from(dmMessages)
      .where(eq(dmMessages.recipientId, owner.id));
    expect(dmRow?.readAt).toBeNull();

    const noContact = await rpc(callReq("message__dm__read", { peerId: peer3.id }), readToken);
    expect(toolResultOf(noContact.body!).isError).toBeUndefined();
    const contacts = await db
      .select({ id: dmContacts.id })
      .from(dmContacts)
      .where(eq(dmContacts.peerId, peer3.id));
    expect(contacts).toHaveLength(0);

    // 群聊：只读查看不推进 lastReadAt
    const group = await createGroup(owner.id, "只读测试群", [student.id]);
    await sendGroupMessage(student.id, group.id, { content: "群未读" });
    const [before] = await db
      .select({ lastReadAt: dmGroupMembers.lastReadAt })
      .from(dmGroupMembers)
      .where(eq(dmGroupMembers.userId, owner.id));
    const groupRead = await rpc(callReq("message__group__read", { groupId: group.id }), readToken);
    expect(toolResultOf(groupRead.body!).isError).toBeUndefined();
    const [after] = await db
      .select({ lastReadAt: dmGroupMembers.lastReadAt })
      .from(dmGroupMembers)
      .where(eq(dmGroupMembers.userId, owner.id));
    expect(after.lastReadAt?.getTime()).toBe(before.lastReadAt?.getTime());

    // read 令牌调用 open 会被拒绝（写权限域缺失），不会产生副作用
    const denied = await rpc(callReq("message__dm__open", { peerId: student.id }), readToken);
    expect(toolResultOf(denied.body!).isError).toBe(true);
    const [stillUnread] = await db
      .select({ readAt: dmMessages.readAt })
      .from(dmMessages)
      .where(eq(dmMessages.recipientId, owner.id));
    expect(stillUnread?.readAt).toBeNull();
  });

  it("resources/read 与 project__skill__read 将大写 UUID 归一为小写", async () => {
    const { owner, token, project } = await scene();
    await ensureProjectSkillFile(project.id, owner.id);
    const upper = project.id.toUpperCase();
    const snapshotRes = await rpc(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "resources/read",
        params: { uri: `agilecampus://project/${upper}` },
      },
      token,
    );
    const snapshotContents = (
      snapshotRes.body!.result as { contents: Array<{ uri: string; text: string }> }
    ).contents;
    expect(snapshotContents[0].uri).toBe(`agilecampus://project/${project.id}`);
    expect(JSON.parse(snapshotContents[0].text).project.id).toBe(project.id);

    const skillRes = await rpc(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "resources/read",
        params: { uri: `agilecampus://project/${upper}/skill.md` },
      },
      token,
    );
    const skillContents = (
      skillRes.body!.result as { contents: Array<{ uri: string; text: string }> }
    ).contents;
    expect(skillContents[0].uri).toBe(`agilecampus://project/${project.id}/skill.md`);

    const readRes = await rpc(callReq("project__skill__read", { projectId: upper }), token);
    const data = toolResultOf(readRes.body!).structuredContent!;
    expect(data).toMatchObject({ found: true, projectId: project.id });
  });
});

describe("令牌治理", () => {
  it("新建令牌默认幽灵审阅 + 默认权限域（不含高危）", async () => {
    const user = await makeUser("owner");
    const created = await createApiToken(user.id, "甲");
    expect(created.executionMode).toBe("ghost_review");
    expect(created.scopes).toEqual(DEFAULT_TOKEN_SCOPES);
    expect(created.scopes).not.toContain("destructive");
  });

  it("可指定执行模式与权限域；未知或空权限域被拒", async () => {
    const user = await makeUser("owner");
    const created = await createApiToken(user.id, "乙", {
      executionMode: "direct",
      scopes: ["read", "destructive", "read"],
    });
    // 去重并按固定顺序排列
    expect(created.scopes).toEqual(["read", "destructive"]);

    await expect(
      createApiToken(user.id, "丙", { scopes: ["root"] as unknown as TokenScope[] }),
    ).rejects.toThrow("权限域无效");
    await expect(createApiToken(user.id, "丁", { scopes: [] })).rejects.toThrow("至少选择一个权限域");
  });

  it("verifyApiToken 兼容旧接口；verifyApiTokenWithPolicy 带出治理策略", async () => {
    const user = await makeUser("owner");
    const { token } = await createApiToken(user.id, "甲", { executionMode: "direct" });
    expect(await verifyApiToken(token)).toBe(user.id);
    expect(await verifyApiTokenWithPolicy(token)).toMatchObject({
      userId: user.id,
      tokenName: "甲",
      executionMode: "direct",
      scopes: DEFAULT_TOKEN_SCOPES,
    });
    expect(await verifyApiTokenWithPolicy("ac_forged")).toBeNull();
  });

  it("authenticateBearer 仍只回 userId；authenticateBearerWithPolicy 回完整策略", async () => {
    const user = await makeUser("owner");
    const { token } = await createApiToken(user.id, "甲");
    const req = new Request("http://test/x", { headers: { authorization: `Bearer ${token}` } });
    expect(await authenticateBearer(req)).toBe(user.id);
    expect(await authenticateBearerWithPolicy(req)).toMatchObject({
      userId: user.id,
      executionMode: "ghost_review",
    });
    expect(await authenticateBearerWithPolicy(new Request("http://test/x"))).toBeNull();
  });

  it("调整策略后立即生效：幽灵审阅改直接写入，同一令牌随后就直写落库", async () => {
    const { owner, token, project } = await scene();
    const before = await rpc(callReq("task__create", { projectId: project.id, title: "改前" }), token);
    expect(proposalOf(before.body!).status).toBe("pending");

    const [{ id }] = await listApiTokens(owner.id);
    await updateApiTokenPolicy(owner.id, id, { executionMode: "direct" });

    const after = await rpc(callReq("task__create", { projectId: project.id, title: "改后" }), token);
    expect(toolResultOf(after.body!).structuredContent).not.toHaveProperty("applied");
    expect(await proposalsFor(project.id)).toHaveLength(1);
  });

  it("只能改本人生效中的令牌", async () => {
    const user = await makeUser("owner");
    const other = await makeUser("other");
    const { id } = await createApiToken(user.id, "甲");

    await expect(updateApiTokenPolicy(other.id, id, { executionMode: "direct" })).rejects.toThrow();
    expect((await listApiTokens(user.id))[0].executionMode).toBe("ghost_review");

    await revokeApiToken(user.id, id);
    await expect(updateApiTokenPolicy(user.id, id, { scopes: ["read"] })).rejects.toThrow("已撤销");
  });
});

// 设置页的令牌表单：控件是非受控的，选中的值随表单提交，由 server action 统一解析。
describe("设置页令牌表单（server action）", () => {
  function form(entries: Array<[string, string]>) {
    const data = new FormData();
    for (const [key, value] of entries) data.append(key, value);
    return data;
  }

  it("生成令牌时按表单落执行模式与权限域", async () => {
    const { owner } = await scene();
    authMock.userId = owner.id;
    const state = await createTokenAction(
      null,
      form([
        ["name", "CI 脚本"],
        ["executionMode", "direct"],
        ["scopes", "task:write"],
        ["scopes", "destructive"],
      ]),
    );
    expect(state).toMatchObject({ token: expect.stringMatching(/^ac_/), name: "CI 脚本" });
    expect((await listApiTokens(owner.id))[0]).toMatchObject({
      name: "CI 脚本",
      executionMode: "direct",
      // 权限域按固定顺序存，与勾选顺序无关
      scopes: ["task:write", "destructive"],
    });
  });

  it("表单里什么策略都没带 → 回落到幽灵审阅 + 默认权限域", async () => {
    const { owner } = await scene();
    authMock.userId = owner.id;
    await createTokenAction(null, form([["name", "默认"]]));
    expect((await listApiTokens(owner.id))[0]).toMatchObject({
      executionMode: "ghost_review",
      scopes: [...DEFAULT_TOKEN_SCOPES],
    });
  });

  it("一个权限域都不勾 → 报错且不生成", async () => {
    const { owner } = await scene();
    authMock.userId = owner.id;
    const state = await createTokenAction(
      null,
      form([["name", "空权限"], ["executionMode", "ghost_review"]]),
    );
    expect(state).toEqual({ error: "至少选择一个权限域" });
    // scene() 已给 owner 建了一枚「测试令牌」：这里只该剩下它
    expect((await listApiTokens(owner.id)).map((t) => t.name)).toEqual(["测试令牌"]);
  });

  it("调整策略后，同一枚令牌立即按新策略生效", async () => {
    const { owner } = await scene();
    authMock.userId = owner.id;
    const { token } = await createApiToken(owner.id, "旧令牌");
    const [{ id }] = await listApiTokens(owner.id);

    const state = await updateTokenPolicyAction(
      null,
      form([["id", id], ["executionMode", "direct"], ["scopes", "read"]]),
    );
    expect(state).toEqual({ ok: true });
    expect(await verifyApiTokenWithPolicy(token)).toMatchObject({
      executionMode: "direct",
      scopes: ["read"],
    });
  });

  it("列表里的模式开关：只翻执行模式，权限域不动", async () => {
    const { owner } = await scene();
    authMock.userId = owner.id;
    const { token, id } = await createApiToken(owner.id, "开关令牌", {
      scopes: ["read", "task:write", "destructive"],
    });

    await setTokenExecutionModeAction(form([["id", id], ["executionMode", "direct"]]));
    expect(await verifyApiTokenWithPolicy(token)).toMatchObject({
      executionMode: "direct",
      scopes: ["read", "task:write", "destructive"],
    });

    await setTokenExecutionModeAction(form([["id", id], ["executionMode", "ghost_review"]]));
    expect(await verifyApiTokenWithPolicy(token)).toMatchObject({
      executionMode: "ghost_review",
      scopes: ["read", "task:write", "destructive"],
    });
  });

  it("模式开关：改不了别人的令牌，也不认非法的执行模式", async () => {
    const { owner, outsider } = await scene();
    const [foreign] = await listApiTokens(outsider.id);

    authMock.userId = owner.id;
    await expect(
      setTokenExecutionModeAction(form([["id", foreign.id], ["executionMode", "direct"]])),
    ).rejects.toThrow("令牌不存在或已撤销");
    await expect(
      setTokenExecutionModeAction(form([["id", foreign.id], ["executionMode", "yolo"]])),
    ).rejects.toThrow("执行模式无效");
    expect((await listApiTokens(outsider.id))[0].executionMode).toBe("ghost_review");
  });

  it("改不了别人的令牌；未登录时报错", async () => {
    const { owner, outsider } = await scene();
    const [foreign] = await listApiTokens(outsider.id);

    authMock.userId = owner.id;
    const state = await updateTokenPolicyAction(
      null,
      form([["id", foreign.id], ["executionMode", "direct"], ["scopes", "read"]]),
    );
    expect(state).toEqual({ error: "令牌不存在或已撤销" });
    expect((await listApiTokens(outsider.id))[0]).toMatchObject({
      name: foreign.name,
      executionMode: "ghost_review",
      scopes: [...DEFAULT_TOKEN_SCOPES],
    });

    authMock.userId = null;
    expect(await updateTokenPolicyAction(null, form([["id", foreign.id]]))).toEqual({ error: "请先登录" });
  });
});

describe("平台动作元数据", () => {
  it("每个动作都有完整的治理元数据", () => {
    for (const def of Object.values(PLATFORM_ACTIONS)) {
      expect(["read", "write", "destructive"]).toContain(def.meta.access);
      expect(def.meta.domain.length).toBeGreaterThan(0);
      expect(typeof def.meta.ghostCapable).toBe("boolean");
    }
  });

  it("未显式标注的按动作名推断", () => {
    expect(PLATFORM_ACTIONS["team.list"].meta).toMatchObject({ access: "read", domain: "team" });
    expect(PLATFORM_ACTIONS["team.dissolve"].meta).toMatchObject({ access: "destructive" });
    expect(PLATFORM_ACTIONS["team.resource.end"].meta).toMatchObject({
      access: "write",
      domain: "resource",
    });
    expect(PLATFORM_ACTIONS["library.upload"].meta).toMatchObject({ access: "write", domain: "library" });
    expect(PLATFORM_ACTIONS["project.milestone.create"].meta.access).toBe("write");
    expect(PLATFORM_ACTIONS["me.history.reset"].meta.access).toBe("destructive");
  });

  it("名不副实的动作显式标注", () => {
    expect(PLATFORM_ACTIONS["message.system.read"].meta.access).toBe("write");
    expect(PLATFORM_ACTIONS["message.dm.open"].meta.access).toBe("write");
    expect(PLATFORM_ACTIONS["message.group.open"].meta.access).toBe("write");
    expect(PLATFORM_ACTIONS["message.dm.read"].meta.access).toBe("read");
    expect(PLATFORM_ACTIONS["message.group.read"].meta.access).toBe("read");
    expect(PLATFORM_ACTIONS["me.password"].meta.access).toBe("destructive");
    expect(PLATFORM_ACTIONS["task.plan.remove"].meta.access).toBe("write");
    expect(PLATFORM_ACTIONS["task.plan.clear"].meta.access).toBe("write");
    expect(PLATFORM_ACTIONS["me.context.delete"].meta.access).toBe("write");
  });

  it("ghostCapable 与幽灵适配器一一对应", () => {
    const flagged = Object.entries(PLATFORM_ACTIONS)
      .filter(([, def]) => def.meta.ghostCapable)
      .map(([name]) => name)
      .sort();
    expect(flagged).toEqual([...GHOST_CAPABLE_ACTIONS].sort());
    expect(flagged).toEqual(["task.complete", "task.create", "task.update", "team.resource.end"]);
  });

  it("权限域映射", () => {
    const scope = (action: keyof typeof PLATFORM_ACTIONS) => requiredScopeFor(PLATFORM_ACTIONS[action].meta);
    expect(scope("project.list")).toBe("read");
    expect(scope("task.create")).toBe("task:write");
    expect(scope("project.milestone.create")).toBe("task:write");
    expect(scope("team.resource.create")).toBe("resource:write");
    expect(scope("library.upload")).toBe("library:write");
    expect(scope("team.dissolve")).toBe("destructive");
    // 契约没单列的写域（团队管理、审批）一律按高危，须显式授权
    expect(scope("approval.decide")).toBe("destructive");
    expect(scope("team.create")).toBe("destructive");
  });

  it("listPlatformActions 带出元数据", () => {
    const listed = listPlatformActions();
    expect(listed.find((a) => a.action === "task.create")).toMatchObject({
      access: "write",
      domain: "task",
      ghostCapable: true,
    });
    expect(listed.find((a) => a.action === "task.list")).toMatchObject({
      access: "read",
      ghostCapable: false,
    });
  });

  it("新增的任务动作可直调：建 / 改 / 完成 / 列", async () => {
    const { owner, project } = await scene();
    const created = (await runPlatformAction(owner.id, "task.create", {
      projectId: project.id,
      title: "直调建任务",
    })) as { id: string };
    await runPlatformAction(owner.id, "task.update", { taskId: created.id, priority: "high" });
    await runPlatformAction(owner.id, "task.complete", { taskId: created.id, completionNote: "完成" });
    expect(await getTaskDetail(owner.id, created.id)).toMatchObject({
      priority: "high",
      status: "done",
      completionNote: "完成",
    });

    const doneOnly = (await runPlatformAction(owner.id, "task.list", {
      projectId: project.id,
      status: "done",
    })) as { tasks: Array<{ id: string }> };
    expect(doneOnly.tasks.map((t) => t.id)).toEqual([created.id]);

    await expect(runPlatformAction(owner.id, "task.update", { taskId: created.id })).rejects.toThrow(
      "至少提供一个待改字段",
    );
  });

  it("team.members.list 须为团队成员：外人持令牌 → 403", async () => {
    const { token, outsiderToken, team } = await scene();
    expect((await actionRoute(actionRequest("team.members.list", { teamId: team.id }, outsiderToken))).status).toBe(
      403,
    );
    const mine = await actionRoute(actionRequest("team.members.list", { teamId: team.id }, token));
    expect(mine.status).toBe(200);
    const { data } = (await mine.json()) as { data: Array<{ name: string; role: string }> };
    expect(data).toEqual(expect.arrayContaining([expect.objectContaining({ name: "owner", role: "admin" })]));
  });
});

describe("POST /api/mcp/sandbox 幽灵试跑沙盒", () => {
  it("未登录 → 401", async () => {
    authMock.userId = null;
    expect((await sandboxRoute(sandboxRequest({ name: "project__list" }))).status).toBe(401);
  });

  it("跨站 Origin → 403", async () => {
    const { owner } = await scene();
    authMock.userId = owner.id;
    const res = await sandboxRoute(
      sandboxRequest({ name: "project__list" }, { origin: "http://evil.test", host: "test" }),
    );
    expect(res.status).toBe(403);
  });

  it("试跑写工具 → 返回待审提案，业务数据不变", async () => {
    const { owner, task } = await scene();
    authMock.userId = owner.id;
    const res = await sandboxRoute(
      sandboxRequest({
        name: "task__complete",
        arguments: { taskId: task.id, completionNote: "沙盒里演练一遍" },
        _meta: { reason: "看看提案长什么样" },
      }),
    );
    expect(res.status).toBe(200);
    const { proposal } = (await res.json()) as { proposal: ProposalView };
    expect(proposal).toMatchObject({
      source: "mcp_external",
      status: "pending",
      agentLabel: "幽灵试跑沙盒",
      triggerEvent: "sandbox.task.complete",
      reasoning: "看看提案长什么样",
    });
    expect((await getTaskDetail(owner.id, task.id)).status).toBe("todo");
  });

  it("入参里的 _meta 同样生效", async () => {
    const { owner, task } = await scene();
    authMock.userId = owner.id;
    const res = await sandboxRoute(
      sandboxRequest({
        name: "task__complete",
        arguments: { taskId: task.id, completionNote: "沙盒里演练一遍", _meta: { reason: "入参里的动机" } },
      }),
    );
    const { proposal } = (await res.json()) as { proposal: ProposalView };
    expect(proposal.reasoning).toBe("入参里的动机");
  });

  it("试跑只读工具 → proposal 为 null，直接返回数据", async () => {
    const { owner, project } = await scene();
    authMock.userId = owner.id;
    const res = await sandboxRoute(sandboxRequest({ name: "project__list" }));
    const body = (await res.json()) as { proposal: ProposalView | null; data: Array<{ id: string }> };
    expect(body.proposal).toBeNull();
    expect(body.data.map((p) => p.id)).toEqual([project.id]);
  });

  it("高危动作与无法转提案的写动作不能试跑 → 400", async () => {
    const { owner, task } = await scene();
    authMock.userId = owner.id;
    const destructive = await sandboxRoute(sandboxRequest({ name: "task__delete", arguments: { taskId: task.id } }));
    expect(destructive.status).toBe(400);
    expect(((await destructive.json()) as { error: string }).error).toContain("高危动作");

    const unsupported = await sandboxRoute(sandboxRequest({ name: "team__create", arguments: { name: "x" } }));
    expect(unsupported.status).toBe(400);
    expect(((await unsupported.json()) as { error: string }).error).toContain("无法转成待审提案");
  });

  it("接受 { action, input } 写法", async () => {
    const { owner, project } = await scene();
    authMock.userId = owner.id;
    const res = await sandboxRoute(
      sandboxRequest({ action: "task.create", input: { projectId: project.id, title: "沙盒建的" } }),
    );
    const { proposal } = (await res.json()) as { proposal: ProposalView };
    expect(proposal.operations[0]).toMatchObject({ kind: "create_task", title: "沙盒建的" });
  });

  it("缺工具名 / 未知工具 → 400", async () => {
    const { owner } = await scene();
    authMock.userId = owner.id;
    expect((await sandboxRoute(sandboxRequest({ arguments: {} }))).status).toBe(400);
    const unknown = await sandboxRoute(sandboxRequest({ name: "task__explode" }));
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: string }).error).toContain("未知工具");
  });
});
