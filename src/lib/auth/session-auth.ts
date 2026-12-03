import crypto from "node:crypto";
import type { PolicyManifest } from "../policy/schema";
import type { SandboxSession } from "../sandbox/types";
import type { CustomizationPlan } from "../types";
import {
  type AuthActor,
  isAuthEnabled,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  verifySessionToken,
} from "./token";

export type { ActorRole, AuthActor } from "./token";
export { isAuthEnabled } from "./token";

export interface ConfiguredAdminUser {
  username: string;
  password: string;
}

export type AuthCheckResult =
  | { ok: true }
  | { ok: false; status: 401 | 403; error: string };

function sha256Buffer(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

export function parseAdminUsers(): ConfiguredAdminUser[] {
  const raw = process.env.STUDIO_AUTH_USERS?.trim();
  if (!raw) return [];
  const users: ConfiguredAdminUser[] = [];
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) continue;
    const username = trimmed.slice(0, colonIdx).trim();
    const password = trimmed.slice(colonIdx + 1);
    if (username && password) {
      users.push({ username, password });
    }
  }
  return users;
}

export function authenticateAdmin(
  username: string,
  password: string,
): AuthActor | null {
  const users = parseAdminUsers();
  if (users.length === 0) return null;

  const userBuf = sha256Buffer(username);
  const passBuf = sha256Buffer(password);

  for (const candidate of users) {
    const cUserBuf = sha256Buffer(candidate.username);
    const cPassBuf = sha256Buffer(candidate.password);
    if (
      crypto.timingSafeEqual(userBuf, cUserBuf) &&
      crypto.timingSafeEqual(passBuf, cPassBuf)
    ) {
      return {
        role: "admin",
        actorId: candidate.username,
        displayName: candidate.username,
      };
    }
  }

  return null;
}

export function generateInviteToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export function hashInviteToken(token: string): string {
  return crypto.createHash("sha256").update(token.trim(), "utf8").digest("hex");
}

export function buildSessionCookie(token: string, maxAgeSeconds = 60 * 60 * 24): string {
  const secureFlag =
    process.env.COOKIE_SECURE?.trim().toLowerCase() === "true" ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(60, Math.floor(maxAgeSeconds))}${secureFlag}`;
}

export function buildClearSessionCookie(): string {
  const secureFlag =
    process.env.COOKIE_SECURE?.trim().toLowerCase() === "true" ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
}

export async function getRequestActor(req?: Request): Promise<AuthActor | null> {
  const cookieHeader = req?.headers.get("cookie") ?? null;
  const rawToken = parseCookieHeader(cookieHeader, SESSION_COOKIE_NAME);
  if (rawToken) {
    const verified = await verifySessionToken(rawToken);
    if (verified) {
      return {
        role: verified.role,
        actorId: verified.actorId,
        displayName: verified.displayName,
        ...(verified.scopedSessionId
          ? { scopedSessionId: verified.scopedSessionId }
          : {}),
      };
    }
  }

  if (!isAuthEnabled()) {
    return {
      role: "admin",
      actorId: "local-admin",
      displayName: "Local Admin",
    };
  }

  return null;
}

export function assertAdmin(actor: AuthActor | null): AuthCheckResult {
  if (!actor) {
    return {
      ok: false,
      status: 401,
      error: "Chưa đăng nhập hoặc phiên đăng nhập đã hết hạn.",
    };
  }
  if (actor.role !== "admin") {
    return {
      ok: false,
      status: 403,
      error: "Chức năng này chỉ dành cho quản trị viên doanh nghiệp.",
    };
  }
  return { ok: true };
}

export function assertCanAccessSession(
  actor: AuthActor | null,
  sessionId: string,
): AuthCheckResult {
  if (!actor) {
    return {
      ok: false,
      status: 401,
      error: "Chưa đăng nhập hoặc liên kết khách hàng đã hết hạn.",
    };
  }
  if (actor.role === "admin") {
    return { ok: true };
  }
  if (!actor.scopedSessionId || actor.scopedSessionId !== sessionId) {
    return {
      ok: false,
      status: 403,
      error: "Bạn không có quyền truy cập phiên làm việc này.",
    };
  }
  return { ok: true };
}

export function redactSessionForCustomer(session: SandboxSession): SandboxSession {
  return {
    ...session,
    workspacePath: "",
    containerId: "",
    containerName: "",
    branchName: "sandbox",
  };
}

export function redactPolicyForCustomer(policy: PolicyManifest): PolicyManifest {
  return {
    version: policy.version,
    projectId: policy.projectId,
    name: policy.name,
    runtime: {
      dockerfilePath: "",
      baseImage: "sandbox",
      installCommand: "",
      devCommand: "",
      buildCheckCommand: "",
      containerPort: policy.runtime.containerPort,
      healthcheckPath: "/",
      dockerNetwork: "",
      envPassthroughAllowlist: [],
    },
    permissions: {
      editableGlobs: [],
      lockedGlobs: [],
      hiddenFromReadGlobs: [],
      allowCreateFiles: policy.permissions.allowCreateFiles,
      allowDeleteFiles: policy.permissions.allowDeleteFiles,
      maxFileSizeBytes: policy.permissions.maxFileSizeBytes,
      maxChangedFilesPerRun: policy.permissions.maxChangedFilesPerRun,
    },
    git: {
      baseBranch: "main",
      branchPrefix: "sandbox/",
      requireBuildPassBeforeCheckpoint: policy.git.requireBuildPassBeforeCheckpoint,
    },
  };
}

export function scrubFilePaths(text: string): string {
  return text.replace(
    /\b(?:src|app|lib|components|config|core|packages)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+/g,
    "[thành phần giao diện]",
  );
}

export function redactPlanForCustomer(plan: CustomizationPlan): CustomizationPlan {
  return {
    summary: scrubFilePaths(plan.summary),
    targetFiles: [],
    blockedRequests: plan.blockedRequests.map((item) => ({
      path: "Vùng lõi hệ thống được bảo vệ",
      reason: scrubFilePaths(item.reason),
      code: item.code,
    })),
    steps: plan.steps.map((s) => scrubFilePaths(s)),
  };
}
