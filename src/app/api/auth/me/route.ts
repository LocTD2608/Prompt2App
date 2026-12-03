import { NextResponse } from "next/server";
import { getRequestActor } from "@/lib/auth/session-auth";
import { isAuthEnabled } from "@/lib/auth/token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const actor = await getRequestActor(req);
  return NextResponse.json({
    authenticated: actor !== null,
    authEnabled: isAuthEnabled(),
    actor,
  });
}
