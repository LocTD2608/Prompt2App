import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as agentPost } from "@/app/api/agent/route";
import { GET as healthGet } from "@/app/api/health/route";
import { POST as sessionsPost } from "@/app/api/sessions/route";
import { runGeminiToolLoop } from "@/lib/agent/providers";
import type { ToolExecutionContext } from "@/lib/agent/tools";
import {
  appendAuditEvent,
  readAuditLog,
  summarizeAuditLogMarkdown,
} from "@/lib/audit/audit-logger";
import { exportSessionChanges, initSessionRepo } from "@/lib/git/git-ops";
import { PolicyGuard } from "@/lib/policy/policy-guard";
import { loadPolicyManifest } from "@/lib/policy/schema";
import { discoverProjects } from "@/lib/projects";
import { checkRateLimit, resetRateLimiter } from "@/lib/rate-limit";
import {
  buildDockerRunArgs,
  resolvePreviewUrl,
} from "@/lib/sandbox/docker-provider";
import { PortAllocator } from "@/lib/sandbox/port-allocator";
import {
  reapIdleSessions,
  rehydrateFromDisk,
  sessionStore,
} from "@/lib/sandbox/session-store";
import type { SandboxProvider, SandboxSession } from "@/lib/sandbox/types";
import { cloneBaseRepoSafely } from "@/lib/sandbox/workspace-fs";

const SAMPLE_APP_DIR = path.resolve(process.cwd(), "sample-base-app");
const SAMPLE_POLICY_PATH = path.join(SAMPLE_APP_DIR, "prompt2app.policy.json");

function makeDummyProvider(destroyedIds: string[]): SandboxProvider {
  return {
    createSession: async () => {
      throw new Error("not implemented");
    },
    getSession: async () => null,
    destroySession: async (sid) => {
      destroyedIds.push(sid);
      sessionStore.delete(sid);
    },
    listFiles: async () => [],
    searchCode: async () => [],
    readFile: async () => ({ content: "", totalLines: 0, permission: "EDITABLE" }),
    patchFile: async () => ({ bytesWritten: 0 }),
    exec: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }),
    runBuildCheck: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }),
    getLogs: async () => "",
    createCheckpoint: async () => ({
      sha: "0".repeat(40),
      message: "init",
      createdAt: 0,
      changedFiles: [],
    }),
    listCheckpoints: async () => [],
    rollbackCheckpoint: async () => {},
    getChangedFiles: async () => [],
    getDiff: async () => "",
    exportChanges: async () => ({
      branchName: "main",
      commitSha: "0".repeat(40),
      changedFiles: [],
      diffText: "",
      patchFilePath: "",
    }),
  };
}

describe("Audit Log, Rate Limiting, Concurrency Caps, Rehydration & Production Config", () => {
  let tmpDir: string;
  let prevSandboxRoot: string | undefined;
  let prevHideSample: string | undefined;
  let prevMaxSessions: string | undefined;
  let prevRateLimit: string | undefined;
  let prevPreviewTemplate: string | undefined;
  let prevGeminiKey: string | undefined;
  let prevLlmTimeout: string | undefined;

  beforeEach(() => {
    resetRateLimiter();
    sessionStore.clear();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "p2a-audit-limits-"));
    prevSandboxRoot = process.env.SANDBOX_ROOT;
    prevHideSample = process.env.HIDE_SAMPLE_PROJECT;
    prevMaxSessions = process.env.MAX_CONCURRENT_SESSIONS;
    prevRateLimit = process.env.RATE_LIMIT_REQUESTS_PER_MINUTE;
    prevPreviewTemplate = process.env.PREVIEW_PUBLIC_URL_TEMPLATE;
    prevGeminiKey = process.env.GEMINI_API_KEY;
    prevLlmTimeout = process.env.LLM_TIMEOUT_MS;

    process.env.SANDBOX_ROOT = tmpDir;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStore.clear();
    resetRateLimiter();

    const restore = (key: string, val: string | undefined) => {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    };
    restore("SANDBOX_ROOT", prevSandboxRoot);
    restore("HIDE_SAMPLE_PROJECT", prevHideSample);
    restore("MAX_CONCURRENT_SESSIONS", prevMaxSessions);
    restore("RATE_LIMIT_REQUESTS_PER_MINUTE", prevRateLimit);
    restore("PREVIEW_PUBLIC_URL_TEMPLATE", prevPreviewTemplate);
    restore("GEMINI_API_KEY", prevGeminiKey);
    restore("LLM_TIMEOUT_MS", prevLlmTimeout);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("writes append-only JSONL audit logs with secret redaction and embeds Audit Summary into CHANGE_SUMMARY.md", async () => {
    const ws = path.join(tmpDir, "sess-aud", "repo");
    const exportDir = path.join(tmpDir, "sess-aud", "exports");
    cloneBaseRepoSafely(SAMPLE_APP_DIR, ws);
    await initSessionRepo(ws, "ai-custom/sess-aud");

    appendAuditEvent({
      sessionId: "sess-aud",
      actorRole: "admin",
      actorId: "admin1",
      action: "SESSION_CREATED",
      summary: "Created with key sk-1234567890abcdef and AIzaSyD1234567890abcd",
      details: { apiKey: "secret-value", token: "ghp_1234567890abcdef" },
      workspacePath: ws,
    });
    appendAuditEvent({
      sessionId: "sess-aud",
      actorRole: "customer",
      actorId: "cust:sess-aud",
      action: "POLICY_DENIED",
      summary: "Attempted payment gateway edit",
      workspacePath: ws,
    });

    const entries = readAuditLog("sess-aud", 50, ws);
    expect(entries).toHaveLength(2);
    expect(entries[0].summary).not.toContain("sk-1234567890abcdef");
    expect(entries[0].summary).not.toContain("AIzaSyD1234567890abcd");
    expect(entries[0].details?.apiKey).toBe("[REDACTED]");
    expect(entries[0].details?.token).toBe("[REDACTED]");

    const md = summarizeAuditLogMarkdown("sess-aud", ws);
    expect(md).toContain("## Audit Summary");
    expect(md).toContain("PolicyGuard Blocked Attempts:** 1");

    const exported = await exportSessionChanges({
      workspacePath: ws,
      exportDir,
      branchName: "ai-custom/sess-aud",
      baseBranch: "main",
      summary: "Approved",
      createPr: false,
      auditSummaryMarkdown: md,
    });
    const summaryContent = fs.readFileSync(exported.summaryFilePath!, "utf8");
    expect(summaryContent).toContain("## Audit Summary");
  });

  it("enforces sliding-window rate limit on checkRateLimit and POST /api/agent", async () => {
    const r1 = checkRateLimit("k1", { maxRequests: 2, windowMs: 60_000, nowMs: 1000 });
    const r2 = checkRateLimit("k1", { maxRequests: 2, windowMs: 60_000, nowMs: 2000 });
    const r3 = checkRateLimit("k1", { maxRequests: 2, windowMs: 60_000, nowMs: 3000 });
    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
    expect(r3.retryAfterSeconds).toBeGreaterThan(0);

    process.env.RATE_LIMIT_REQUESTS_PER_MINUTE = "1";
    const reqInit = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        threadId: "t",
        runId: "r",
        messages: [{ id: "m1", role: "user", content: "Hi" }],
        forwardedProps: { sessionId: "missing" },
      }),
    };
    const first = await agentPost(new Request("http://localhost:3000/api/agent", reqInit));
    expect(first.status).toBe(200);
    const second = await agentPost(new Request("http://localhost:3000/api/agent", reqInit));
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBeTruthy();
  });

  it("enforces MAX_CONCURRENT_SESSIONS (HTTP 429) on POST /api/sessions", async () => {
    process.env.MAX_CONCURRENT_SESSIONS = "1";
    const policy = loadPolicyManifest(SAMPLE_POLICY_PATH);
    const ws = path.join(tmpDir, "sess-cap", "repo");
    fs.mkdirSync(ws, { recursive: true });
    sessionStore.set({
      session: {
        sessionId: "sess-cap",
        projectId: policy.projectId,
        workspacePath: ws,
        containerId: "cid-cap",
        containerName: "p2a-sess-cap",
        previewPort: 4100,
        previewUrl: "http://127.0.0.1:4100",
        branchName: "ai-custom/sess-cap",
        status: "running",
        createdAt: Date.now(),
      },
      policy,
      policyGuard: new PolicyGuard(ws, policy),
      baseRepoPath: SAMPLE_APP_DIR,
      provider: makeDummyProvider([]),
    });

    const res = await sessionsPost(
      new Request("http://localhost:3000/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: policy.projectId }),
      }),
    );
    expect(res.status).toBe(429);
  });

  it("rehydrates live sessions from sessions.json, reserves ports, removes orphan containers, and reaps idle sessions", async () => {
    const policy = loadPolicyManifest(SAMPLE_POLICY_PATH);
    const liveWs = path.join(tmpDir, "sess-live", "repo");
    fs.mkdirSync(liveWs, { recursive: true });

    const destroyedIds: string[] = [];
    const provider = makeDummyProvider(destroyedIds);
    const liveSession: SandboxSession = {
      sessionId: "sess-live",
      projectId: policy.projectId,
      workspacePath: liveWs,
      containerId: "cid-live",
      containerName: "p2a-sess-live",
      previewPort: 4115,
      previewUrl: "http://127.0.0.1:4115",
      branchName: "ai-custom/sess-live",
      status: "running",
      createdAt: 1000,
    };

    sessionStore.set({
      session: liveSession,
      policy,
      policyGuard: new PolicyGuard(liveWs, policy),
      baseRepoPath: SAMPLE_APP_DIR,
      provider,
      lastActivityAt: 1000,
    });
    // Simulate process restart clearing in-memory Map while sessions.json stays on disk
    sessionStore.clear();
    expect(sessionStore.count()).toBe(0);

    const allocator = new PortAllocator({ startPort: 4115, endPort: 4120 });
    const removedContainers: string[] = [];

    const rehydrated = await rehydrateFromDisk({
      provider,
      portAllocator: allocator,
      listContainers: async () => [
        { id: "cid-live", name: "p2a-sess-live", state: "running", sessionId: "sess-live" },
        { id: "cid-orphan", name: "p2a-orphan", state: "exited", sessionId: "sess-gone" },
      ],
      removeContainer: async (idOrName) => {
        removedContainers.push(idOrName);
      },
    });

    expect(rehydrated.restored).toBe(1);
    expect(rehydrated.cleanedOrphans).toBe(1);
    expect(removedContainers).toEqual(["cid-orphan"]);
    expect(allocator.getAllocatedPorts()).toContain(4115);
    expect(sessionStore.get("sess-live")?.session.status).toBe("running");

    const reaped = await reapIdleSessions(60, 1000 + 61 * 60_000);
    expect(reaped).toEqual(["sess-live"]);
    expect(destroyedIds).toEqual(["sess-live"]);
  });

  it("applies Docker hardening flags, PREVIEW_PUBLIC_URL_TEMPLATE, HIDE_SAMPLE_PROJECT=true, and /api/health", async () => {
    const policy = loadPolicyManifest(SAMPLE_POLICY_PATH);
    const args = buildDockerRunArgs({
      containerName: "p2a-sec",
      sessionId: "sess-sec",
      previewPort: 4102,
      workspacePath: "/tmp/ws",
      imageTag: "img:latest",
      policy,
      usePrebuiltNodeModulesVolume: true,
    });
    expect(args).toContain("--cap-drop=ALL");
    expect(args).toContain("--security-opt=no-new-privileges:true");
    expect(args).toContain("managed-by=prompt2app-studio");
    expect(args).toContain("p2a-session=sess-sec");

    process.env.PREVIEW_PUBLIC_URL_TEMPLATE = "https://{port}.preview.corp.vn";
    expect(resolvePreviewUrl(4102, "sess-sec")).toBe("https://4102.preview.corp.vn");

    process.env.HIDE_SAMPLE_PROJECT = "true";
    expect(discoverProjects().some((p) => p.isSample)).toBe(false);

    const healthRes = await healthGet(new Request("http://localhost:3000/api/health"));
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      status: string;
      checks?: { llm?: unknown };
    };
    expect(["healthy", "degraded"]).toContain(healthJson.status);
    expect(healthJson.checks?.llm).toBeDefined();
  });

  it("aborts Gemini API requests cleanly when LLM_TIMEOUT_MS expires", async () => {
    process.env.GEMINI_API_KEY = "AIzaTestTimeoutKey123456";
    process.env.LLM_TIMEOUT_MS = "30";

    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    );

    const policy = loadPolicyManifest(SAMPLE_POLICY_PATH);
    const ctx: ToolExecutionContext = {
      sessionId: "sess-to",
      provider: makeDummyProvider([]),
      policyGuard: new PolicyGuard(SAMPLE_APP_DIR, policy),
      modifiedFilesInRun: new Set<string>(),
    };

    await expect(
      runGeminiToolLoop({
        systemPrompt: "sys",
        userPrompt: "usr",
        allowedTools: ["list_files"],
        ctx,
      }),
    ).rejects.toThrow(/vượt quá thời gian chờ/);
  });
});
