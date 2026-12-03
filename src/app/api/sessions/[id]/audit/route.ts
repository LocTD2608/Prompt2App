import { NextResponse } from "next/server";
import { readAuditLog, readRawAuditLog } from "@/lib/audit/audit-logger";
import { assertAdmin, getRequestActor } from "@/lib/auth/session-auth";
import { ensureRuntimeInitialized, sessionStore } from "@/lib/sandbox/session-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  await ensureRuntimeInitialized();
  const { id } = await context.params;
  const actor = await getRequestActor(req);
  const adminCheck = assertAdmin(actor);
  if (!adminCheck.ok) {
    return NextResponse.json({ error: adminCheck.error }, { status: adminCheck.status });
  }

  const record = sessionStore.get(id);
  if (!record) {
    return NextResponse.json(
      { error: `Không tìm thấy phiên sandbox "${id}".` },
      { status: 404 },
    );
  }

  const url = new URL(req.url);
  if (url.searchParams.get("download") === "1") {
    const raw = readRawAuditLog(id, record.session.workspacePath);
    return new Response(raw, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Content-Disposition": `attachment; filename="audit-${id}.jsonl"`,
      },
    });
  }

  const limitParam = Number(url.searchParams.get("limit") || 200);
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.floor(limitParam) : 200;
  const entries = readAuditLog(id, limit, record.session.workspacePath);

  return NextResponse.json({
    sessionId: id,
    entries,
  });
}
