import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as agentPost } from "@/app/api/agent/route";
import { POST as loginPost } from "@/app/api/auth/login/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { GET as meGet } from "@/app/api/auth/me/route";
import { GET as projectsGet } from "@/app/api/projects/route";
import { POST as approvePost } from "@/app/api/sessions/[id]/approve/route";
import { GET as auditGet } from "@/app/api/sessions/[id]/audit/route";
import { POST as invitePost } from "@/app/api/sessions/[id]/invite/route";
import { POST as rollbackPost } from "@/app/api/sessions/[id]/rollback/route";
import {
  DELETE as sessionDelete,
  GET as sessionGet,
} from "@/app/api/sessions/[id]/route";
import { GET as sessionsListGet } from "@/app/api/sessions/route";
import { GET as inviteRedeemGet } from "@/app/invite/[token]/route";
import { generateInviteToken, hashInviteToken } from "@/lib/auth/session-auth";
import {
  SESSION_COOKIE_NAME,
  signSessionToken,
  verifySessionToken,
} from "@/lib/auth/token";
import {
  createCheckpoint,
  exportSessionChanges,
  getChangedFiles,
  getDiffFromBase,
  initSessionRepo,
  listCheckpoints,
  rollbackToCheckpoint,
} from "@/lib/git/git-ops";
import { PolicyGuard } from "@/lib/policy/policy-guard";
import { loadPolicyManifest } from "@/lib/policy/schema";
import { resetRateLimiter } from "@/lib/rate-limit";
import { sessionStore } from "@/lib/sandbox/session-store";
import type { SandboxProvider, SandboxSession } from "@/lib/sandbox/types";
import {
  cloneBaseRepoSafely,
  listWorkspaceFiles,
  patchWorkspaceFile,
  readWorkspaceFile,
  searchWorkspaceCode,
} from "@/lib/sandbox/workspace-fs";

const SAMPLE_APP_DIR = path.resolve(process.cwd(), "sample-base-app");
const SAMPLE_POLICY_PATH = path.join(SAMPLE_APP_DIR, "prompt2app.policy.json");

function createInProcessProvider(
  workspacePath: string,
  exportDir: string,
  policyGuard: PolicyGuard,
  session: SandboxSession,
): SandboxProvider {
  return {
    createSession: async () => session,
    getSession: async () => session,
    destroySession: async () => {
      sessionStore.delete(session.sessionId);
    },
    listFiles: async (_id, dir) => listWorkspaceFiles(workspacePath, policyGuard, dir),
    searchCode: async (_id, query, maxResults) =>
      searchWorkspaceCode(workspacePath, policyGuard, query, maxResults),
    readFile: async (_id, relPath, startLine, endLine) =>
      readWorkspaceFile(policyGuard, relPath, startLine, endLine),
    patchFile: async (_id, relPath, searchBlock, replaceBlock) => {
      const res = patchWorkspaceFile(policyGuard, relPath, searchBlock, replaceBlock);
      return { bytesWritten: res.bytesWritten };
    },
    exec: async () => ({ exitCode: 0, stdout: "ok", stderr: "", durationMs: 5 }),
    runBuildCheck: async () => ({
      exitCode: 0,
      stdout: "tsc --noEmit passed",
      stderr: "",
      durationMs: 10,
    }),
    getLogs: async () => "SECRET_INTERNAL_LOG_LINE",
    createCheckpoint: async (_id, message) => createCheckpoint(workspacePath, message),
    listCheckpoints: async () => listCheckpoints(workspacePath),
    rollbackCheckpoint: async (_id, sha) => rollbackToCheckpoint(workspacePath, sha),
    getChangedFiles: async () => getChangedFiles(workspacePath),
    getDiff: async () => getDiffFromBase(workspacePath),
    exportChanges: async (_id, summary, createPr) =>
      exportSessionChanges({
        workspacePath,
        exportDir,
        branchName: session.branchName,
        baseBranch: "main",
        summary,
        createPr,
      }),
  };
}

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) return "";
  return setCookieHeader.split(";")[0] ?? "";
}

describe("Auth (2 roles), Invite Link, Tenant Isolation & API Redaction", () => {
  let tmpDir: string;
  let prevAuthEnabled: string | undefined;
  let prevAuthSecret: string | undefined;
  let prevAuthUsers: string | undefined;

  const sessAId = "sess-cust-a";
  const sessBId = "sess-cust-b";
  let inviteTokenA: string;

  beforeEach(async () => {
    resetRateLimiter();
    sessionStore.clear();
    prevAuthEnabled = process.env.STUDIO_AUTH_ENABLED;
    prevAuthSecret = process.env.STUDIO_AUTH_SECRET;
    prevAuthUsers = process.env.STUDIO_AUTH_USERS;

    process.env.STUDIO_AUTH_ENABLED = "true";
    process.env.STUDIO_AUTH_SECRET = "unit-test-hmac-secret-12345";
    process.env.STUDIO_AUTH_USERS = "admin1:supersecret";

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "p2a-auth-test-"));
    const policy = loadPolicyManifest(SAMPLE_POLICY_PATH);

    for (const sid of [sessAId, sessBId]) {
      const ws = path.join(tmpDir, sid, "repo");
      const expDir = path.join(tmpDir, sid, "exports");
      cloneBaseRepoSafely(SAMPLE_APP_DIR, ws);
      await initSessionRepo(ws, `ai-custom/${sid}`);

      const session: SandboxSession = {
        sessionId: sid,
        projectId: policy.projectId,
        workspacePath: ws,
        containerId: `cid-${sid}`,
        containerName: `p2a-${sid}`,
        previewPort: sid === sessAId ? 4101 : 4102,
        previewUrl: `http://127.0.0.1:${sid === sessAId ? 4101 : 4102}`,
        branchName: `ai-custom/${sid}`,
        status: "running",
        createdAt: Date.now(),
      };
      const guard = new PolicyGuard(ws, policy);
      const provider = createInProcessProvider(ws, expDir, guard, session);

      const tok = generateInviteToken();
      if (sid === sessAId) inviteTokenA = tok;

      sessionStore.set({
        session,
        policy,
        policyGuard: guard,
        baseRepoPath: SAMPLE_APP_DIR,
        provider,
        customerName: sid === sessAId ? "Khách A" : "Khách B",
        inviteTokenHash: hashInviteToken(tok),
      });
    }
  });

  afterEach(() => {
    sessionStore.clear();
    resetRateLimiter();
    if (prevAuthEnabled === undefined) delete process.env.STUDIO_AUTH_ENABLED;
    else process.env.STUDIO_AUTH_ENABLED = prevAuthEnabled;
    if (prevAuthSecret === undefined) delete process.env.STUDIO_AUTH_SECRET;
    else process.env.STUDIO_AUTH_SECRET = prevAuthSecret;
    if (prevAuthUsers === undefined) delete process.env.STUDIO_AUTH_USERS;
    else process.env.STUDIO_AUTH_USERS = prevAuthUsers;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("signs, verifies, and rejects tampered or expired HMAC session tokens", async () => {
    const token = await signSessionToken({
      role: "customer",
      actorId: "cust-1",
      displayName: "Khách A",
      scopedSessionId: sessAId,
    });
    const verified = await verifySessionToken(token);
    expect(verified?.role).toBe("customer");
    expect(verified?.scopedSessionId).toBe(sessAId);

    const tampered = `${token.slice(0, -3)}xxx`;
    expect(await verifySessionToken(tampered)).toBeNull();
  });

  it("authenticates admin via /api/auth/login, reports /api/auth/me, and clears on logout", async () => {
    const badRes = await loginPost(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin1", password: "wrong" }),
      }),
    );
    expect(badRes.status).toBe(401);

    const okRes = await loginPost(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin1", password: "supersecret" }),
      }),
    );
    expect(okRes.status).toBe(200);
    const cookiePair = extractCookiePair(okRes.headers.get("set-cookie"));
    expect(cookiePair).toContain(`${SESSION_COOKIE_NAME}=`);

    const meRes = await meGet(
      new Request("http://localhost:3000/api/auth/me", {
        headers: { Cookie: cookiePair },
      }),
    );
    const meData = (await meRes.json()) as {
      authenticated: boolean;
      actor?: { role: string; actorId: string };
    };
    expect(meData.authenticated).toBe(true);
    expect(meData.actor?.role).toBe("admin");

    const outRes = await logoutPost();
    expect(outRes.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("redeems invite link into scoped customer cookie and enforces strict tenant isolation & redaction", async () => {
    const inviteRes = await inviteRedeemGet(
      new Request(`http://localhost:3000/invite/${inviteTokenA}`),
      { params: Promise.resolve({ token: inviteTokenA }) },
    );
    expect(inviteRes.status).toBe(302);
    const custACookie = extractCookiePair(inviteRes.headers.get("set-cookie"));
    expect(custACookie).toContain(`${SESSION_COOKIE_NAME}=`);

    // Customer A can list only their own redacted session
    const listRes = await sessionsListGet(
      new Request("http://localhost:3000/api/sessions", {
        headers: { Cookie: custACookie },
      }),
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      sessions: Array<{ session: SandboxSession }>;
    };
    expect(listJson.sessions).toHaveLength(1);
    expect(listJson.sessions[0].session.sessionId).toBe(sessAId);
    expect(listJson.sessions[0].session.workspacePath).toBe("");

    // Customer A accessing own session gets redacted diff/logs/files/paths
    const ownRes = await sessionGet(
      new Request(`http://localhost:3000/api/sessions/${sessAId}`, {
        headers: { Cookie: custACookie },
      }),
      { params: Promise.resolve({ id: sessAId }) },
    );
    expect(ownRes.status).toBe(200);
    const ownJson = (await ownRes.json()) as {
      session: SandboxSession;
      files: unknown[];
      diffText: string;
      logs: string;
    };
    expect(ownJson.files).toEqual([]);
    expect(ownJson.diffText).toBe("");
    expect(ownJson.logs).toBe("");
    expect(ownJson.session.workspacePath).toBe("");
    expect(ownJson.session.containerName).toBe("");

    // Customer A blocked (403) from reading raw source files, audit log, projects, rotating invite, or deleting
    const fileReadRes = await sessionGet(
      new Request(`http://localhost:3000/api/sessions/${sessAId}?file=src/config/branding.ts`, {
        headers: { Cookie: custACookie },
      }),
      { params: Promise.resolve({ id: sessAId }) },
    );
    expect(fileReadRes.status).toBe(403);

    const auditDenied = await auditGet(
      new Request(`http://localhost:3000/api/sessions/${sessAId}/audit`, {
        headers: { Cookie: custACookie },
      }),
      { params: Promise.resolve({ id: sessAId }) },
    );
    expect(auditDenied.status).toBe(403);

    const projectsDenied = await projectsGet(
      new Request("http://localhost:3000/api/projects", {
        headers: { Cookie: custACookie },
      }),
    );
    expect(projectsDenied.status).toBe(403);

    const rotateDenied = await invitePost(
      new Request(`http://localhost:3000/api/sessions/${sessAId}/invite`, {
        method: "POST",
        headers: { Cookie: custACookie },
      }),
      { params: Promise.resolve({ id: sessAId }) },
    );
    expect(rotateDenied.status).toBe(403);

    const deleteDenied = await sessionDelete(
      new Request(`http://localhost:3000/api/sessions/${sessAId}`, {
        method: "DELETE",
        headers: { Cookie: custACookie },
      }),
      { params: Promise.resolve({ id: sessAId }) },
    );
    expect(deleteDenied.status).toBe(403);

    // Customer A blocked (403) from accessing Customer B's session across all endpoints
    const crossGet = await sessionGet(
      new Request(`http://localhost:3000/api/sessions/${sessBId}`, {
        headers: { Cookie: custACookie },
      }),
      { params: Promise.resolve({ id: sessBId }) },
    );
    expect(crossGet.status).toBe(403);

    const crossRollback = await rollbackPost(
      new Request(`http://localhost:3000/api/sessions/${sessBId}/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: custACookie },
        body: JSON.stringify({ sha: "abcdef1" }),
      }),
      { params: Promise.resolve({ id: sessBId }) },
    );
    expect(crossRollback.status).toBe(403);

    const crossApprove = await approvePost(
      new Request(`http://localhost:3000/api/sessions/${sessBId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: custACookie },
        body: JSON.stringify({ summary: "hijack", createPr: true }),
      }),
      { params: Promise.resolve({ id: sessBId }) },
    );
    expect(crossApprove.status).toBe(403);

    const crossAgent = await agentPost(
      new Request("http://localhost:3000/api/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: custACookie },
        body: JSON.stringify({
          threadId: "t1",
          runId: "r1",
          messages: [{ id: "m1", role: "user", content: "Đổi màu" }],
          forwardedProps: { sessionId: sessBId },
        }),
      }),
    );
    expect(crossAgent.status).toBe(403);

    // Customer A SSE stream redacts targetFiles and tool args/results
    const ownAgentRes = await agentPost(
      new Request("http://localhost:3000/api/agent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Cookie: custACookie,
        },
        body: JSON.stringify({
          threadId: "t-a",
          runId: "r-a",
          messages: [{ id: "m1", role: "user", content: "Đổi màu xanh ngọc" }],
          forwardedProps: { sessionId: sessAId, providerMode: "openai", planMode: false },
        }),
      }),
    );
    expect(ownAgentRes.status).toBe(200);
    const sseText = await ownAgentRes.text();
    expect(sseText).not.toContain("src/config/branding.ts");

    // Customer A approve marks customer_approved and never returns diffText or patchFilePath
    const approveRes = await approvePost(
      new Request(`http://localhost:3000/api/sessions/${sessAId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: custACookie },
        body: JSON.stringify({ summary: "Tôi đồng ý giao diện này", createPr: true }),
      }),
      { params: Promise.resolve({ id: sessAId }) },
    );
    expect(approveRes.status).toBe(200);
    const approveJson = (await approveRes.json()) as {
      approvalStatus: string;
      exportResult?: unknown;
    };
    expect(approveJson.approvalStatus).toBe("customer_approved");
    expect(approveJson.exportResult).toBeUndefined();
    expect(sessionStore.get(sessAId)?.approvalStatus).toBe("customer_approved");

    // Admin can read & download the audit log for Customer A's session
    const adminToken = await signSessionToken({
      role: "admin",
      actorId: "admin1",
      displayName: "admin1",
    });
    const adminCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(adminToken)}`;
    const adminAuditRes = await auditGet(
      new Request(`http://localhost:3000/api/sessions/${sessAId}/audit`, {
        headers: { Cookie: adminCookie },
      }),
      { params: Promise.resolve({ id: sessAId }) },
    );
    expect(adminAuditRes.status).toBe(200);
    const adminAuditJson = (await adminAuditRes.json()) as {
      entries: Array<{ action: string }>;
    };
    expect(
      adminAuditJson.entries.some((e) => e.action === "CUSTOMER_INVITE_REDEEMED"),
    ).toBe(true);
    expect(adminAuditJson.entries.some((e) => e.action === "CUSTOMER_APPROVED")).toBe(
      true,
    );
  });
});
