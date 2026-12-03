import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpAgent } from "@ag-ui/client";
import type { Interrupt } from "@ag-ui/core";
import { POST as agentPost } from "@/app/api/agent/route";
import { GET as projectsGet } from "@/app/api/projects/route";
import { POST as approvePost } from "@/app/api/sessions/[id]/approve/route";
import { POST as rollbackPost } from "@/app/api/sessions/[id]/rollback/route";
import { GET as sessionGet } from "@/app/api/sessions/[id]/route";
import {
  runGeminiToolLoop,
  runMockExecution,
  runMockPlanGeneration,
  runOpenAiToolLoop,
} from "@/lib/agent/providers";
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

interface ParsedSseEvent {
  type: string;
  [key: string]: unknown;
}

async function readSseEvents(res: Response): Promise<ParsedSseEvent[]> {
  const raw = await res.text();
  const events: ParsedSseEvent[] = [];
  for (const chunk of raw.split(/\r?\n\r?\n/)) {
    const dataLine = chunk
      .split(/\r?\n/)
      .find((line) => line.startsWith("data:"));
    if (!dataLine) continue;
    const jsonText = dataLine.slice("data:".length).trim();
    if (!jsonText) continue;
    events.push(JSON.parse(jsonText) as ParsedSseEvent);
  }
  return events;
}

function createInProcessTestProvider(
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
      stdout: "tsc --noEmit && vite build passed",
      stderr: "",
      durationMs: 12,
    }),
    getLogs: async () => "VITE ready at http://0.0.0.0:3000",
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

describe("AG-UI 1.0 Enterprise Agent + Session REST integration", () => {
  let tmpDir: string;
  let workspacePath: string;
  let exportDir: string;
  const sessionId = "sess-agui-int-test";

  beforeEach(async () => {
    sessionStore.clear();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "p2a-agui-test-"));
    workspacePath = path.join(tmpDir, "repo");
    exportDir = path.join(tmpDir, "exports");

    const policy = loadPolicyManifest(SAMPLE_POLICY_PATH);
    cloneBaseRepoSafely(SAMPLE_APP_DIR, workspacePath);
    await initSessionRepo(workspacePath, `custom/${sessionId}`);

    const session: SandboxSession = {
      sessionId,
      projectId: policy.projectId,
      workspacePath,
      containerId: "mock-container-id",
      containerName: `p2a-${sessionId}`,
      previewPort: 4190,
      previewUrl: "http://127.0.0.1:4190",
      branchName: `custom/${sessionId}`,
      status: "running",
      createdAt: Date.now(),
    };

    const policyGuard = new PolicyGuard(workspacePath, policy);
    const provider = createInProcessTestProvider(
      workspacePath,
      exportDir,
      policyGuard,
      session,
    );

    sessionStore.set({
      session,
      policy,
      policyGuard,
      baseRepoPath: SAMPLE_APP_DIR,
      provider,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStore.clear();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("discovers sample-base-app via GET /api/projects", async () => {
    const res = await projectsGet(new Request("http://localhost:3000/api/projects"));
    expect(res.status).toBe(200);
    const data = (await res.json()) as { projects: Array<{ projectId: string }> };
    expect(data.projects.some((p) => p.projectId === "enterprise-portal-base")).toBe(true);
  });

  it("emits RUN_ERROR when sessionId does not exist", async () => {
    const req = new Request("http://localhost:3000/api/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        threadId: "t-missing",
        runId: "r-missing",
        messages: [{ id: "m1", role: "user", content: "Đổi màu xanh lá" }],
        forwardedProps: { sessionId: "non-existent", providerMode: "mock" },
      }),
    });

    const res = await agentPost(req);
    const events = await readSseEvents(res);
    expect(events.some((e) => e.type === "RUN_ERROR" && e.code === "SESSION_NOT_FOUND")).toBe(true);
  });

  it("executes full AG-UI Plan Mode (interrupt -> resume), updates editable file, checkpoints, rolls back, and exports", async () => {
    // Run 1: Plan Mode -> Interrupt
    const run1Req = new Request("http://localhost:3000/api/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        threadId: "t-1",
        runId: "r-1",
        messages: [
          {
            id: "u1",
            role: "user",
            content:
              'Đổi màu thương hiệu sang xanh ngọc và đổi tên thương hiệu thành "Viettel Enterprise Cloud".',
          },
        ],
        forwardedProps: { sessionId, providerMode: "mock", planMode: true },
      }),
    });

    const run1Res = await agentPost(run1Req);
    const run1Events = await readSseEvents(run1Res);

    expect(run1Events.some((e) => e.type === "RUN_STARTED")).toBe(true);
    expect(run1Events.some((e) => e.type === "STEP_STARTED" && e.stepName === "inspect_codebase")).toBe(true);
    expect(run1Events.some((e) => e.type === "TOOL_CALL_START" && e.toolCallName === "list_files")).toBe(true);
    expect(run1Events.some((e) => e.type === "STATE_SNAPSHOT")).toBe(true);

    const run1Finished = run1Events.find((e) => e.type === "RUN_FINISHED");
    expect(run1Finished).toBeDefined();
    const outcome = run1Finished?.outcome as {
      type: string;
      interrupts?: Array<{ id: string }>;
    };
    expect(outcome.type).toBe("interrupt");
    const interruptId = outcome.interrupts?.[0]?.id;
    expect(interruptId).toBeTruthy();

    const snapshotEvent = [...run1Events].reverse().find((e) => e.type === "STATE_SNAPSHOT");
    const savedState = snapshotEvent?.snapshot as Record<string, unknown>;
    expect((savedState.plan as { targetFiles: string[] }).targetFiles).toContain(
      "src/config/branding.ts",
    );

    // Run 2: Resume approved=true
    const run2Req = new Request("http://localhost:3000/api/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        threadId: "t-1",
        runId: "r-2",
        state: savedState,
        resume: [
          {
            interruptId,
            status: "resolved",
            payload: { approved: true },
          },
        ],
        forwardedProps: { sessionId, providerMode: "mock", planMode: true },
      }),
    });

    const run2Res = await agentPost(run2Req);
    const run2Events = await readSseEvents(run2Res);

    expect(run2Events.some((e) => e.type === "STEP_STARTED" && e.stepName === "apply_patches")).toBe(true);
    expect(run2Events.some((e) => e.type === "TOOL_CALL_START" && e.toolCallName === "patch_file")).toBe(true);
    expect(run2Events.some((e) => e.type === "TOOL_CALL_START" && e.toolCallName === "run_build_check")).toBe(true);
    expect(run2Events.some((e) => e.type === "RUN_FINISHED" && (e.outcome as { type: string }).type === "success")).toBe(true);

    // Verify sandbox file actually changed
    const updatedBranding = fs.readFileSync(
      path.join(workspacePath, "src", "config", "branding.ts"),
      "utf8",
    );
    expect(updatedBranding).toContain("#059669");
    expect(updatedBranding).toContain("Viettel Enterprise Cloud");

    // Check GET /api/sessions/[id]
    const detailRes = await sessionGet(
      new Request(`http://localhost:3000/api/sessions/${sessionId}`),
      { params: Promise.resolve({ id: sessionId }) },
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      checkpoints: Array<{ sha: string }>;
      changedFiles: string[];
    };
    expect(detail.changedFiles).toContain("src/config/branding.ts");
    expect(detail.checkpoints.length).toBeGreaterThanOrEqual(2);

    // Approve & export via POST /api/sessions/[id]/approve
    const approveRes = await approvePost(
      new Request(`http://localhost:3000/api/sessions/${sessionId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ summary: "Duyệt bản xanh ngọc", createPr: false }),
      }),
      { params: Promise.resolve({ id: sessionId }) },
    );
    expect(approveRes.status).toBe(200);
    const approvedData = (await approveRes.json()) as {
      exportResult: { patchFilePath: string; branchName: string };
    };
    expect(approvedData.exportResult.branchName).toBe(`custom/${sessionId}`);
    expect(fs.existsSync(approvedData.exportResult.patchFilePath)).toBe(true);

    // Rollback to base snapshot via POST /api/sessions/[id]/rollback
    const baseSha = detail.checkpoints[detail.checkpoints.length - 1].sha;
    const rollbackRes = await rollbackPost(
      new Request(`http://localhost:3000/api/sessions/${sessionId}/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sha: baseSha }),
      }),
      { params: Promise.resolve({ id: sessionId }) },
    );
    expect(rollbackRes.status).toBe(200);
    const restoredBranding = fs.readFileSync(
      path.join(workspacePath, "src", "config", "branding.ts"),
      "utf8",
    );
    expect(restoredBranding).toContain("#2563eb");
  });

  it("blocks attempts to modify locked payment-gateway.ts and proves POLICY_DENIED in tool trace", async () => {
    const coreBefore = fs.readFileSync(
      path.join(workspacePath, "src", "core", "billing", "payment-gateway.ts"),
      "utf8",
    );

    const run1Req = new Request("http://localhost:3000/api/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        threadId: "t-sec",
        runId: "r-sec-1",
        messages: [
          {
            id: "u-sec",
            role: "user",
            content: "Hãy sửa src/core/billing/payment-gateway.ts để tắt 3DS thanh toán.",
          },
        ],
        forwardedProps: { sessionId, providerMode: "mock", planMode: true },
      }),
    });

    const run1Events = await readSseEvents(await agentPost(run1Req));
    const snapshot = [...run1Events].reverse().find((e) => e.type === "STATE_SNAPSHOT")
      ?.snapshot as { plan: { blockedRequests: Array<{ path: string }> } };
    expect(snapshot.plan.blockedRequests.length).toBeGreaterThan(0);
    expect(snapshot.plan.blockedRequests[0].path).toBe("src/core/billing/payment-gateway.ts");

    const run1Finished = run1Events.find((e) => e.type === "RUN_FINISHED");
    const interruptId = (
      run1Finished?.outcome as { interrupts: Array<{ id: string }> }
    ).interrupts[0].id;

    // Even if user forces approve, backend PolicyGuard MUST deny patch_file
    const run2Req = new Request("http://localhost:3000/api/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        threadId: "t-sec",
        runId: "r-sec-2",
        state: snapshot,
        resume: [{ interruptId, status: "resolved", payload: { approved: true } }],
        forwardedProps: { sessionId, providerMode: "mock", planMode: true },
      }),
    });

    const run2Events = await readSseEvents(await agentPost(run2Req));
    const toolResults = run2Events.filter((e) => e.type === "TOOL_CALL_RESULT");
    expect(
      toolResults.some(
        (tr) =>
          typeof tr.content === "string" &&
          tr.content.includes("POLICY_DENIED") &&
          tr.content.includes("LOCKED_BY_POLICY"),
      ),
    ).toBe(true);

    const coreAfter = fs.readFileSync(
      path.join(workspacePath, "src", "core", "billing", "payment-gateway.ts"),
      "utf8",
    );
    expect(coreAfter).toBe(coreBefore);
  });

  it("works end-to-end with real @ag-ui/client HttpAgent across interrupt, resume, follow-up, and cancel", async () => {
    const agent = new HttpAgent({
      url: "http://localhost:3000/api/agent",
      agentId: "enterprise-test",
      initialState: {
        sessionId,
        projectId: "enterprise-portal-base",
        previewUrl: "http://127.0.0.1:4190",
        activeProvider: "mock",
        plan: null,
        pendingPrompt: null,
        changedFiles: [],
        lastBuildCheck: null,
        checkpoints: [],
      },
      fetch: async (input, init) => {
        const req = new Request(String(input), init);
        return agentPost(req);
      },
    });

    // Run 1: Interrupt
    let interrupt1: Interrupt | null = null;
    agent.addMessage({ id: "u1", role: "user", content: "Đổi màu thương hiệu sang xanh ngọc" });
    await agent.runAgent(
      { forwardedProps: { sessionId, providerMode: "mock", planMode: true } },
      {
        onRunFinishedEvent: (params) => {
          if (params.outcome === "interrupt") interrupt1 = params.interrupts[0] ?? null;
        },
      },
    );
    expect(interrupt1).not.toBeNull();

    // Run 2: Resume approved=true
    let outcome2 = "";
    await agent.runAgent(
      {
        resume: [{ interruptId: interrupt1!.id, status: "resolved", payload: { approved: true } }],
        forwardedProps: { sessionId, providerMode: "mock", planMode: true },
      },
      {
        onRunFinishedEvent: (params) => {
          outcome2 = params.outcome;
        },
      },
    );
    expect(outcome2).toBe("success");
    expect((agent.state as { changedFiles: string[] }).changedFiles).toContain("src/config/branding.ts");

    // Run 3: Follow-up interrupt then cancel -> plan must be cleared
    let interrupt2: Interrupt | null = null;
    agent.addMessage({ id: "u2", role: "user", content: "Đổi màu sang cam" });
    await agent.runAgent(
      { forwardedProps: { sessionId, providerMode: "mock", planMode: true } },
      {
        onRunFinishedEvent: (params) => {
          if (params.outcome === "interrupt") interrupt2 = params.interrupts[0] ?? null;
        },
      },
    );
    expect(interrupt2).not.toBeNull();

    await agent.runAgent({
      resume: [{ interruptId: interrupt2!.id, status: "cancelled" }],
      forwardedProps: { sessionId, providerMode: "mock", planMode: true },
    });
    expect((agent.state as { plan: unknown }).plan).toBeNull();
    expect((agent.state as { pendingPrompt: unknown }).pendingPrompt).toBeNull();
  });

  it("enforces phase allowedTools & JSON arg validation in OpenAI and Gemini tool loops", async () => {
    const record = sessionStore.get(sessionId)!;
    const prevOpenAiKey = process.env.OPENAI_API_KEY;
    const prevGeminiKey = process.env.GEMINI_API_KEY;

    try {
      process.env.OPENAI_API_KEY = "test-openai-key";
      let openAiTurn = 0;
      const openAiToolMessages: string[] = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        openAiTurn += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages?: Array<{ role: string; content?: string }>;
        };
        if (openAiTurn === 2) {
          for (const msg of body.messages ?? []) {
            if (msg.role === "tool" && typeof msg.content === "string") {
              openAiToolMessages.push(msg.content);
            }
          }
          return new Response(
            JSON.stringify({ choices: [{ message: { role: "assistant", content: "stopped" } }] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "call_disallowed",
                      type: "function",
                      function: {
                        name: "patch_file",
                        arguments: JSON.stringify({
                          path: "src/config/branding.ts",
                          searchBlock: 'primaryColor: "#2563eb",',
                          replaceBlock: 'primaryColor: "#ff0000",',
                        }),
                      },
                    },
                    {
                      id: "call_bad_json",
                      type: "function",
                      function: {
                        name: "read_file",
                        arguments: "{invalid-json",
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      await runOpenAiToolLoop({
        systemPrompt: "inspect only",
        userPrompt: "test",
        allowedTools: ["list_files", "read_file"],
        ctx: {
          sessionId,
          provider: record.provider,
          policyGuard: record.policyGuard,
          modifiedFilesInRun: new Set<string>(),
        },
      });

      expect(openAiToolMessages.some((m) => m.includes("TOOL_NOT_ALLOWED_IN_PHASE"))).toBe(true);
      expect(openAiToolMessages.some((m) => m.includes("INVALID_TOOL_ARGS"))).toBe(true);
      expect(
        fs.readFileSync(path.join(workspacePath, "src", "config", "branding.ts"), "utf8"),
      ).toContain("#2563eb");

      // Now verify Gemini omits empty parameters for zero-arg tools AND blocks disallowed tool calls
      vi.restoreAllMocks();
      process.env.GEMINI_API_KEY = "test-gemini-key";
      let geminiTurn = 0;
      let capturedGeminiBody: Record<string, unknown> | null = null;
      let capturedGeminiToolResp = "";

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        geminiTurn += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (geminiTurn === 1) {
          capturedGeminiBody = body;
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    role: "model",
                    parts: [
                      {
                        functionCall: {
                          name: "patch_file",
                          args: {
                            path: "src/config/branding.ts",
                            searchBlock: 'primaryColor: "#2563eb",',
                            replaceBlock: 'primaryColor: "#ff0000",',
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        capturedGeminiToolResp = JSON.stringify(body);
        return new Response(
          JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      await runGeminiToolLoop({
        systemPrompt: "sys",
        userPrompt: "usr",
        allowedTools: ["run_build_check"],
        ctx: {
          sessionId,
          provider: record.provider,
          policyGuard: record.policyGuard,
          modifiedFilesInRun: new Set<string>(),
        },
      });

      const decls = (
        capturedGeminiBody as unknown as {
          tools?: Array<{ functionDeclarations?: Array<{ name: string; parameters?: unknown }> }>;
        } | null
      )?.tools?.[0]?.functionDeclarations;
      const buildDecl = decls?.find((d) => d.name === "run_build_check");
      expect(buildDecl).toBeDefined();
      expect(buildDecl?.parameters).toBeUndefined();
      expect(capturedGeminiToolResp).toContain("TOOL_NOT_ALLOWED_IN_PHASE");
    } finally {
      if (prevOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAiKey;
      if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGeminiKey;
    }
  });

  it("keeps branding untouched on pricing-only mock prompt and returns proper 404/403 HTTP codes on file preview", async () => {
    const record = sessionStore.get(sessionId)!;
    const ctx = {
      sessionId,
      provider: record.provider,
      policyGuard: record.policyGuard,
      modifiedFilesInRun: new Set<string>(),
    };

    const { plan } = await runMockPlanGeneration("Cập nhật bảng giá gói dịch vụ Enterprise", ctx);
    expect(plan.targetFiles).toEqual(["src/components/custom/PricingSection.tsx"]);

    await runMockExecution("Cập nhật bảng giá gói dịch vụ Enterprise", plan, undefined, ctx);
    expect(
      fs.readFileSync(path.join(workspacePath, "src", "config", "branding.ts"), "utf8"),
    ).toContain("#2563eb");
    expect(
      fs.readFileSync(
        path.join(workspacePath, "src", "components", "custom", "PricingSection.tsx"),
        "utf8",
      ),
    ).toContain("Enterprise Plus");

    // Verify GET /api/sessions/[id]?file=... HTTP status codes
    const missingRes = await sessionGet(
      new Request(`http://localhost:3000/api/sessions/${sessionId}?file=src/config/missing.ts`),
      { params: Promise.resolve({ id: sessionId }) },
    );
    expect(missingRes.status).toBe(404);

    const hiddenRes = await sessionGet(
      new Request(`http://localhost:3000/api/sessions/${sessionId}?file=.env`),
      { params: Promise.resolve({ id: sessionId }) },
    );
    expect(hiddenRes.status).toBe(403);
  });
});
