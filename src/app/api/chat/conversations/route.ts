import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import {
  startPersonalConversation,
  toAssistantConversationSummary,
} from "@/lib/agent/conversation";
import { chatErrorResponse } from "@/lib/agent/chat-http";

const createSchema = z.object({
  contextProjectId: z.uuid().nullable().optional(),
});

/**
 * 「新对话」：建一条空的个人会话。
 *
 * 最近一条如果本来就是空的就复用它（见 `startPersonalConversation`），
 * 所以连点「新对话」不会堆出一串空会话。身份只取 session。
 */
export async function POST(req?: Request) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  const rawBody = req ? await req.json().catch(() => ({})) : {};
  const parsed = createSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  }

  try {
    const conv = await startPersonalConversation(
      session.user.id,
      parsed.data.contextProjectId,
    );
    return NextResponse.json({
      conversation: toAssistantConversationSummary(conv),
    });
  } catch (e) {
    return chatErrorResponse(e, "[POST /api/chat/conversations]");
  }
}
