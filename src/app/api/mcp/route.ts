import { handleMcpDelete, handleMcpGet, handleMcpPost } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// MCP Streamable HTTP 网关：POST 收 JSON-RPC 2.0（initialize / tools/list / tools/call），
// Bearer 个人访问令牌鉴权。传输细节与治理分流都在 lib/mcp/server.ts，这里只做挂载。
export async function POST(req: Request) {
  return handleMcpPost(req);
}

// 本网关不提供服务端推送的 SSE 流：按协议返回 405，客户端便不会反复来连
export async function GET() {
  return handleMcpGet();
}

export async function DELETE(req: Request) {
  return handleMcpDelete(req);
}
