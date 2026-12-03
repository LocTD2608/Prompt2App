import { NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditEvent } from "@/lib/audit/audit-logger";
import {
  assertCanAccessSession,
  getRequestActor,
  redactSessionForCustomer,
} from "@/lib/auth/session-auth";
import { ensureRuntimeInitialized, sessionStore } from "@/lib/sandbox/session-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RollbackBodySchema = z.object({
  sha: z.string().min(7).max(40),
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

  let body: z.infer<typeof RollbackBodySchema>;
  try {
    body = RollbackBodySchema.parse(await req.json());
  } catch {
    return NextResponse.json(
      { error: "Thiếu hoặc sai định dạng SHA checkpoint." },
      { status: 400 },
    );
  }

  try {
    sessionStore.touch(id);
    await record.provider.rollbackCheckpoint(id, body.sha);
    appendAuditEvent({
      sessionId: id,
      actorRole: actor!.role,
      actorId: actor!.actorId,
      action: "CHECKPOINT_ROLLBACK",
      summary: `Hoàn tác workspace về Git Checkpoint ${body.sha.slice(0, 7)}.`,
      details: { sha: body.sha },
      workspacePath: record.session.workspacePath,
    });

    if (actor!.role === "customer") {
      const [checkpoints, changedFiles] = await Promise.all([
        record.provider.listCheckpoints(id),
        record.provider.getChangedFiles(id),
      ]);
      return NextResponse.json({
        session: redactSessionForCustomer(record.session),
        checkpoints: checkpoints.map((c) => ({ ...c, changedFiles: [] })),
        changedFiles: [],
        changedFilesCount: changedFiles.length,
        diffText: "",
        files: [],
      });
    }

    const [checkpoints, changedFiles, diffText, files] = await Promise.all([
      record.provider.listCheckpoints(id),
      record.provider.getChangedFiles(id),
      record.provider.getDiff(id),
      record.provider.listFiles(id, "."),
    ]);

    return NextResponse.json({
      session: record.session,
      checkpoints,
      changedFiles,
      changedFilesCount: changedFiles.length,
      diffText,
      files,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Hoàn tác checkpoint thất bại." },
      { status: 400 },
    );
  }
}
