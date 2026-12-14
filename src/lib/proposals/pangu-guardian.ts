import { eq } from "drizzle-orm";
import { generateText } from "ai";
import { db } from "@/db";
import { aiProposals } from "@/db/schema";
import { runWithModelFallback } from "@/lib/agent/model";
import { serializeProposalRow } from "./bridge";
import { broadcastProject } from "./events";
import type { PanguAuditStatus } from "./types";

type AuditResult = { status: "approved" | "flagged"; note: string };

function parseAudit(text: string): AuditResult | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const raw = (fenced?.[1] ?? text).trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as {
      status?: unknown;
      note?: unknown;
    };
    if (parsed.status !== "approved" && parsed.status !== "flagged") return null;
    return {
      status: parsed.status,
      note: typeof parsed.note === "string" && parsed.note.trim()
        ? parsed.note.trim().slice(0, 500)
        : parsed.status === "approved"
          ? "盘古复核通过，未发现与项目事实冲突的操作。"
          : "盘古复核发现风险，请人工确认后再落库。",
    };
  } catch {
    return null;
  }
}

/**
 * mcp_external 提案的异步盘古二次复核。
 *
 * 只做旁路审计，不阻塞 submitProposal：复核完成/失败都回写 ai_proposals 并通过
 * SSE 推 proposal.updated。模型调用失败时标记 skipped，让人工仍能拍板。
 */
export async function reviewProposalWithPangu(proposalId: string): Promise<void> {
  const [row] = await db.select().from(aiProposals).where(eq(aiProposals.id, proposalId));
  if (!row || row.status !== "pending") return;
  if (row.panguAuditStatus !== "pending") return;

  let status: PanguAuditStatus = "skipped";
  let note = "";
  try {
    // 盘古不可用时自动换另一套 API 复核；两边都失败则走下面的 skipped 降级，人工仍能拍板
    const result = await runWithModelFallback((model) =>
      generateText({
        model,
        temperature: 0,
        prompt: [
          "你是 AgileCampus 的华为云盘古监理官。只审计提案是否与给出的项目事实冲突，不要改写提案。",
          "请输出 JSON：{\"status\":\"approved\"|\"flagged\",\"note\":\"不超过120字的中文结论\"}。",
          "只有发现实体不存在、时间倒挂、依赖成环、权限越界或明显幻觉时才 flagged。",
          "",
          `标题：${row.title}`,
          `理由：${row.reasoning}`,
          `操作：${JSON.stringify(row.operationsJson)}`,
          `护栏报告：${JSON.stringify(row.guardrailReportJson)}`,
        ].join("\n"),
      }),
    );
    const audit = parseAudit(result.text);
    if (audit) {
      status = audit.status;
      note = audit.note;
    } else {
      status = "flagged";
      note = "盘古复核未返回可解析的结论，请人工确认。";
    }
  } catch (error) {
    status = "skipped";
    note = `盘古复核暂不可用：${error instanceof Error ? error.message.slice(0, 160) : "未知错误"}`;
  }

  const [updated] = await db
    .update(aiProposals)
    .set({ panguAuditStatus: status, panguAuditNote: note })
    .where(eq(aiProposals.id, proposalId))
    .returning();
  if (!updated) return;
  broadcastProject(updated.projectId, {
    type: "proposal.updated",
    proposal: serializeProposalRow(updated),
  });
}
