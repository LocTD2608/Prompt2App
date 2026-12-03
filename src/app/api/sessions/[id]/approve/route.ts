import { NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditEvent } from "@/lib/audit/audit-logger";
import { assertCanAccessSession, getRequestActor } from "@/lib/auth/session-auth";
import { ensureRuntimeInitialized, sessionStore } from "@/lib/sandbox/session-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ApproveBodySchema = z.object({
  summary: z.string().default("Khách hàng duyệt chốt bản tùy biến."),
  createPr: z.boolean().optional().default(false),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  await ensureRuntimeInitialized();
  const { id } = await context.params;
  const actor = await getRequestActor(req);
  const access = assertCanAccessSession(actor, id);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  const record = sessionStore.get(id);
  if (!record) {
    return NextResponse.json(
      { error: `Không tìm thấy phiên sandbox "${id}".` },
      { status: 404 },
    );
  }

  let body: z.infer<typeof ApproveBodySchema>;
  try {
    const raw = (await req.json().catch(() => ({}))) as unknown;
    body = ApproveBodySchema.parse(raw);
  } catch {
    return NextResponse.json({ error: "Dữ liệu duyệt chốt không hợp lệ." }, { status: 400 });
  }

  try {
    sessionStore.touch(id);

    if (actor!.role === "customer") {
      await record.provider.exportChanges(id, body.summary, false);
      sessionStore.update(id, { approvalStatus: "customer_approved" });
      appendAuditEvent({
        sessionId: id,
        actorRole: actor!.role,
        actorId: actor!.actorId,
        action: "CUSTOMER_APPROVED",
        summary: body.summary,
        workspacePath: record.session.workspacePath,
      });

      return NextResponse.json({
        approvalStatus: "customer_approved",
        submittedAt: Date.now(),
        message:
          "Cảm ơn bạn! Yêu cầu duyệt bản tùy biến đã được gửi tới đội ngũ kỹ sư doanh nghiệp để rà soát và triển khai.",
      });
    }

    const exportResult = await record.provider.exportChanges(
      id,
      body.summary,
      body.createPr,
    );
    sessionStore.update(id, { approvalStatus: "exported" });
    appendAuditEvent({
      sessionId: id,
      actorRole: actor!.role,
      actorId: actor!.actorId,
      action: "ADMIN_EXPORTED",
      summary: `Xuất bàn giao nhánh "${exportResult.branchName}" (${exportResult.changedFiles.length} tệp).`,
      details: {
        branchName: exportResult.branchName,
        commitSha: exportResult.commitSha,
        pullRequestUrl: exportResult.pullRequestUrl,
      },
      workspacePath: record.session.workspacePath,
    });

    return NextResponse.json({
      exportResult,
      approvalStatus: "exported",
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Xuất bàn giao thất bại." },
      { status: 500 },
    );
  }
}
