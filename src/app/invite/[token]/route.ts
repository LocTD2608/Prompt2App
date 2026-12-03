import { NextResponse } from "next/server";
import { appendAuditEvent } from "@/lib/audit/audit-logger";
import { buildSessionCookie, hashInviteToken } from "@/lib/auth/session-auth";
import { signSessionToken } from "@/lib/auth/token";
import { ensureRuntimeInitialized, sessionStore } from "@/lib/sandbox/session-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ token: string }> },
): Promise<Response> {
  await ensureRuntimeInitialized();
  const { token } = await context.params;
  const tokenHash = hashInviteToken(token);
  const record = sessionStore.findByInviteTokenHash(tokenHash);

  if (!record) {
    return new NextResponse(
      `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Liên kết không hợp lệ</title></head><body style="font-family:sans-serif;background:#020617;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0"><div style="max-width:440px;padding:24px;border:1px solid #1e293b;border-radius:12px;background:#0f172a"><h2 style="margin:0 0 8px;color:#fb7185">Liên kết mời không hợp lệ hoặc đã hết hạn</h2><p style="margin:0;font-size:14px;color:#94a3b8">Vui lòng liên hệ kỹ sư doanh nghiệp để nhận liên kết phiên làm việc mới.</p></div></body></html>`,
      {
        status: 404,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }

  const displayName = record.customerName || "Khách hàng";
  const customerActorId = `customer:${record.session.sessionId}`;
  const sessionToken = await signSessionToken(
    {
      role: "customer",
      actorId: customerActorId,
      displayName,
      scopedSessionId: record.session.sessionId,
    },
    60 * 60 * 24,
  );

  sessionStore.touch(record.session.sessionId);
  appendAuditEvent({
    sessionId: record.session.sessionId,
    actorRole: "customer",
    actorId: customerActorId,
    action: "CUSTOMER_INVITE_REDEEMED",
    summary: `Khách hàng "${displayName}" đã mở phiên qua Invite Link.`,
    workspacePath: record.session.workspacePath,
  });

  const publicOrigin = process.env.STUDIO_PUBLIC_URL?.trim() || new URL(req.url).origin;
  const res = NextResponse.redirect(new URL("/", publicOrigin), { status: 302 });
  res.headers.append("Set-Cookie", buildSessionCookie(sessionToken, 60 * 60 * 24));
  return res;
}
