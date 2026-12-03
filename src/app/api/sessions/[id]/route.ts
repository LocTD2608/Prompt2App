import { NextResponse } from "next/server";
import { appendAuditEvent } from "@/lib/audit/audit-logger";
import {
  assertAdmin,
  assertCanAccessSession,
  getRequestActor,
  redactPolicyForCustomer,
  redactSessionForCustomer,
} from "@/lib/auth/session-auth";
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

  sessionStore.touch(id);
  const url = new URL(req.url);
  const fileToRead = url.searchParams.get("file");

  if (fileToRead) {
    const adminOnly = assertAdmin(actor);
    if (!adminOnly.ok) {
      return NextResponse.json({ error: adminOnly.error }, { status: adminOnly.status });
    }

    try {
      const fileContent = await record.provider.readFile(id, fileToRead, 1, 250);
      return NextResponse.json({
        path: fileToRead,
        ...fileContent,
      });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const status =
        code === "FILE_NOT_FOUND" ? 404 : code === "IS_DIRECTORY" ? 400 : 403;
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Không thể đọc tệp." },
        { status },
      );
    }
  }

  try {
    if (actor!.role === "customer") {
      const [checkpoints, changedFiles] = await Promise.all([
        record.provider.listCheckpoints(id),
        record.provider.getChangedFiles(id),
      ]);

      return NextResponse.json({
        session: redactSessionForCustomer(record.session),
        policy: redactPolicyForCustomer(record.policy),
        files: [],
        checkpoints: checkpoints.map((c) => ({ ...c, changedFiles: [] })),
        changedFiles: [],
        changedFilesCount: changedFiles.length,
        diffText: "",
        logs: "",
        customerName: record.customerName,
        approvalStatus: record.approvalStatus,
        lastActivityAt: record.lastActivityAt,
      });
    }

    const [files, checkpoints, changedFiles, diffText, logs] = await Promise.all([
      record.provider.listFiles(id, "."),
      record.provider.listCheckpoints(id),
      record.provider.getChangedFiles(id),
      record.provider.getDiff(id),
      record.provider.getLogs(id, 100),
    ]);

    return NextResponse.json({
      session: record.session,
      policy: record.policy,
      files,
      checkpoints,
      changedFiles,
      changedFilesCount: changedFiles.length,
      diffText,
      logs,
      customerName: record.customerName,
      approvalStatus: record.approvalStatus,
      lastActivityAt: record.lastActivityAt,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Không thể tải trạng thái phiên." },
      { status: 500 },
    );
  }
}

export async function DELETE(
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

  try {
    appendAuditEvent({
      sessionId: id,
      actorRole: actor!.role,
      actorId: actor!.actorId,
      action: "SESSION_DESTROYED",
      summary: `Admin đóng & hủy phiên Docker Sandbox "${id}".`,
      workspacePath: record.session.workspacePath,
    });
    await record.provider.destroySession(id);
    return NextResponse.json({ destroyed: true, sessionId: id });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Không thể hủy phiên sandbox." },
      { status: 500 },
    );
  }
}
