import { NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditEvent } from "@/lib/audit/audit-logger";
import {
  assertAdmin,
  generateInviteToken,
  getRequestActor,
  hashInviteToken,
  redactPolicyForCustomer,
  redactSessionForCustomer,
} from "@/lib/auth/session-auth";
import { findProjectById } from "@/lib/projects";
import { getDefaultSandboxProvider } from "@/lib/sandbox/docker-provider";
import {
  ensureRuntimeInitialized,
  getMaxConcurrentSessions,
  sessionStore,
} from "@/lib/sandbox/session-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CreateSessionBodySchema = z.object({
  projectId: z.string().min(1),
  customerName: z.string().max(120).optional(),
  envVars: z.record(z.string()).optional(),
});

function buildInviteUrl(req: Request, inviteToken: string): string {
  const publicOrigin = process.env.STUDIO_PUBLIC_URL?.trim() || new URL(req.url).origin;
  return `${publicOrigin.replace(/\/+$/, "")}/invite/${inviteToken}`;
}

export async function GET(req: Request): Promise<Response> {
  await ensureRuntimeInitialized();
  const actor = await getRequestActor(req);
  if (!actor) {
    return NextResponse.json(
      { error: "Chưa đăng nhập hoặc phiên đã hết hạn." },
      { status: 401 },
    );
  }

  if (actor.role === "customer") {
    const rec = actor.scopedSessionId ? sessionStore.get(actor.scopedSessionId) : null;
    return NextResponse.json({
      sessions: rec
        ? [
            {
              session: redactSessionForCustomer(rec.session),
              policy: redactPolicyForCustomer(rec.policy),
              customerName: rec.customerName,
              approvalStatus: rec.approvalStatus,
              lastActivityAt: rec.lastActivityAt,
            },
          ]
        : [],
    });
  }

  const sessions = sessionStore.list().map((rec) => ({
    session: rec.session,
    policy: rec.policy,
    customerName: rec.customerName,
    approvalStatus: rec.approvalStatus,
    lastActivityAt: rec.lastActivityAt,
  }));
  return NextResponse.json({ sessions });
}

export async function POST(req: Request): Promise<Response> {
  await ensureRuntimeInitialized();
  const actor = await getRequestActor(req);
  const adminCheck = assertAdmin(actor);
  if (!adminCheck.ok) {
    return NextResponse.json({ error: adminCheck.error }, { status: adminCheck.status });
  }

  const maxConcurrent = getMaxConcurrentSessions();
  if (sessionStore.count() >= maxConcurrent) {
    return NextResponse.json(
      {
        error: `Đã đạt giới hạn tối đa ${maxConcurrent} phiên Docker Sandbox đang chạy đồng thời. Vui lòng đóng bớt phiên cũ trước khi tạo mới.`,
        code: "MAX_CONCURRENT_SESSIONS_REACHED",
      },
      { status: 429 },
    );
  }

  let body: z.infer<typeof CreateSessionBodySchema>;
  try {
    const raw = (await req.json()) as unknown;
    body = CreateSessionBodySchema.parse(raw);
  } catch (err) {
    return NextResponse.json(
      {
        error: "Request body không hợp lệ.",
        details: err instanceof Error ? err.message : undefined,
      },
      { status: 400 },
    );
  }

  const project = findProjectById(body.projectId);
  if (!project) {
    return NextResponse.json(
      { error: `Không tìm thấy dự án Base Code "${body.projectId}".` },
      { status: 404 },
    );
  }

  const sessionId = `sess-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}`;
  const provider = getDefaultSandboxProvider();

  try {
    const session = await provider.createSession({
      sessionId,
      baseRepoPath: project.baseRepoPath,
      policy: project.policy,
      envVars: body.envVars,
    });

    const inviteToken = generateInviteToken();
    const customerName = body.customerName?.trim() || undefined;
    const updatedRecord = sessionStore.update(sessionId, {
      customerName,
      inviteTokenHash: hashInviteToken(inviteToken),
      approvalStatus: "editing",
      lastActivityAt: Date.now(),
    });

    appendAuditEvent({
      sessionId,
      actorRole: actor!.role,
      actorId: actor!.actorId,
      action: "SESSION_CREATED",
      summary: `Khởi tạo phiên Sandbox cho dự án "${project.name}"${customerName ? ` (Khách: ${customerName})` : ""}.`,
      details: {
        projectId: project.projectId,
        previewPort: session.previewPort,
        customerName,
      },
      workspacePath: session.workspacePath,
    });

    const [files, checkpoints] = await Promise.all([
      provider.listFiles(sessionId, "."),
      provider.listCheckpoints(sessionId),
    ]);

    return NextResponse.json(
      {
        session,
        policy: project.policy,
        files,
        checkpoints,
        customerName: updatedRecord?.customerName,
        approvalStatus: updatedRecord?.approvalStatus ?? "editing",
        inviteToken,
        inviteUrl: buildInviteUrl(req, inviteToken),
      },
      { status: 201 },
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Không thể khởi tạo Docker Sandbox session.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
