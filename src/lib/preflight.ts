import { isAuthEnabled, parseAdminUsers } from "./auth/session-auth";
import { getAuthSecret } from "./auth/token";
import { discoverProjects } from "./projects";
import { checkDockerAvailability } from "./sandbox/docker-provider";
import { getMaxConcurrentSessions, sessionStore } from "./sandbox/session-store";

export interface PreflightReport {
  ok: boolean;
  status: "healthy" | "degraded";
  timestamp: string;
  checks: {
    docker: { available: boolean; version?: string; osType?: string; error?: string };
    projects: { count: number; projectIds: string[] };
    sessions: { active: number; max: number };
    auth: { enabled: boolean; adminUserCount: number; warnings: string[] };
    llm: {
      defaultProvider: string;
      geminiConfigured: boolean;
      openaiConfigured: boolean;
      openaiBaseUrlConfigured: boolean;
    };
  };
}

export async function runPreflightChecks(): Promise<PreflightReport> {
  const [docker, projects] = await Promise.all([
    checkDockerAvailability(),
    Promise.resolve(discoverProjects()),
  ]);

  const authEnabled = isAuthEnabled();
  const adminUsers = parseAdminUsers();
  const warnings: string[] = [];

  if (authEnabled && adminUsers.length === 0) {
    warnings.push("STUDIO_AUTH_ENABLED=true nhưng chưa cấu hình STUDIO_AUTH_USERS.");
  }
  if (
    authEnabled &&
    getAuthSecret() === "p2a-dev-insecure-default-secret-change-in-production"
  ) {
    warnings.push("STUDIO_AUTH_SECRET đang dùng giá trị mặc định dev.");
  }
  if (projects.length === 0) {
    warnings.push("Chưa phát hiện dự án Base Code nào có prompt2app.policy.json.");
  }

  const ok = docker.available && projects.length > 0;

  return {
    ok,
    status: ok ? "healthy" : "degraded",
    timestamp: new Date().toISOString(),
    checks: {
      docker,
      projects: {
        count: projects.length,
        projectIds: projects.map((p) => p.projectId),
      },
      sessions: {
        active: sessionStore.count(),
        max: getMaxConcurrentSessions(),
      },
      auth: {
        enabled: authEnabled,
        adminUserCount: adminUsers.length,
        warnings,
      },
      llm: {
        defaultProvider: process.env.DEFAULT_PROVIDER?.trim() || "auto",
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
        openaiConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
        openaiBaseUrlConfigured: Boolean(process.env.OPENAI_BASE_URL?.trim()),
      },
    },
  };
}
