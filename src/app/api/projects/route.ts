import { NextResponse } from "next/server";
import { assertAdmin, getRequestActor } from "@/lib/auth/session-auth";
import { discoverProjects } from "@/lib/projects";
import { checkDockerAvailability } from "@/lib/sandbox/docker-provider";
import { ensureRuntimeInitialized } from "@/lib/sandbox/session-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  await ensureRuntimeInitialized();
  const actor = await getRequestActor(req);
  const adminCheck = assertAdmin(actor);
  if (!adminCheck.ok) {
    return NextResponse.json({ error: adminCheck.error }, { status: adminCheck.status });
  }

  const [projects, docker] = await Promise.all([
    Promise.resolve(discoverProjects()),
    checkDockerAvailability(),
  ]);

  return NextResponse.json({
    projects: projects.map((p) => ({
      projectId: p.projectId,
      name: p.name,
      isSample: p.isSample,
      policy: p.policy,
    })),
    docker,
  });
}
