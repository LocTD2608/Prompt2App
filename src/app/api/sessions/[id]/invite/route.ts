import { NextResponse } from "next/server";
import { appendAuditEvent } from "@/lib/audit/audit-logger";
import {
  assertAdmin,
  generateInviteToken,
  getRequestActor,
  hashInviteToken,
} from "@/lib/auth/session-auth";
import { ensureRuntimeInitialized, sessionStore } from "@/lib/sandbox/session-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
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

  const inviteToken = generateInviteToken();
  sessionStore.update(id, { inviteTokenHash: hashInviteToken(inviteToken) });
  appendAuditEvent({
    sessionId: id,
    actorRole: actor!.role,
    actorId: actor!.actorId,
    action: "INVITE_ROTATED",
    summary: "Admin tạo lại liên kết mời (Invite Link) mới cho khách hàng.",
    workspacePath: record.session.workspacePath,
  });

  const publicOrigin = process.env.STUDIO_PUBLIC_URL?.trim() || new URL(req.url).origin;
  const inviteUrl = `${publicOrigin.replace(/\/+$/, "")}/invite/${inviteToken}`;

  return NextResponse.json({ inviteToken, inviteUrl });
}
