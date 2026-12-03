import { NextResponse } from "next/server";
import { getRequestActor } from "@/lib/auth/session-auth";
import { runPreflightChecks } from "@/lib/preflight";
import { ensureRuntimeInitialized } from "@/lib/sandbox/session-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  await ensureRuntimeInitialized();
  const [report, actor] = await Promise.all([
    runPreflightChecks(),
    getRequestActor(req),
  ]);

  if (actor?.role === "admin") {
    return NextResponse.json(report, { status: 200 });
  }

  return NextResponse.json(
    {
      ok: report.ok,
      status: report.status,
      timestamp: report.timestamp,
    },
    { status: 200 },
  );
}
