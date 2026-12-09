import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runInspectionAndPlan } from "@/lib/agent/orchestrator";
import {
  resetProviderFailoverState,
  resolveProviderChain,
} from "@/lib/agent/providers";
import type { ToolExecutionContext } from "@/lib/agent/tools";
import { readAuditLog } from "@/lib/audit/audit-logger";
import { PolicyGuard } from "@/lib/policy/policy-guard";
import { loadPolicyManifest } from "@/lib/policy/schema";
import type { SandboxProvider } from "@/lib/sandbox/types";

const SAMPLE_APP_DIR = path.resolve(process.cwd(), "sample-base-app");
const SAMPLE_POLICY_PATH = path.join(SAMPLE_APP_DIR, "prompt2app.policy.json");

function createTempToolContext(): { ctx: ToolExecutionContext; tmpRoot: string } {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "p2a-failover-test-"));
  const workspacePath = path.join(tmpRoot, "repo");
  fs.mkdirSync(path.join(workspacePath, "src", "config"), { recursive: true });
  fs.writeFileSync(
    path.join(workspacePath, "src", "config", "branding.ts"),
    'export const branding = { companyName: "Demo", primaryColor: "#2563eb" };\n',
    "utf8",
  );
  const policy = loadPolicyManifest(SAMPLE_POLICY_PATH);
  const policyGuard = new PolicyGuard(workspacePath, policy);

  const provider = {
    listFiles: async () => [],
    searchCode: async () => [],
    readFile: async () => ({ content: "", totalLines: 1, permission: "EDITABLE" as const }),
    patchFile: async () => ({ bytesWritten: 0 }),
    runBuildCheck: async () => ({ exitCode: 0, stdout: "ok", stderr: "", durationMs: 1 }),
  } as unknown as SandboxProvider;

  return {
    tmpRoot,
    ctx: {
      sessionId: "sess-failover-test",
      provider,
      policyGuard,
      modifiedFilesInRun: new Set<string>(),
      workspacePath,
    },
  };
}

describe("Bidirectional LLM provider failover (Gemini <-> OpenRouter)", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const tempRoots: string[] = [];

  beforeEach(() => {
    for (const k of [
      "DEFAULT_PROVIDER",
      "GEMINI_API_KEY",
      "GEMINI_MODEL",
      "OPENAI_API_KEY",
      "OPENAI_BASE_URL",
      "OPENAI_MODEL",
      "LLM_FAILOVER_COOLDOWN_MS",
    ]) {
      savedEnv[k] = process.env[k];
    }
    process.env.DEFAULT_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "AIzaTestFailoverKey123456";
    process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
    process.env.OPENAI_API_KEY = "test-openrouter-key-123456";
    process.env.OPENAI_BASE_URL = "https://openrouter.ai/api/v1";
    process.env.OPENAI_MODEL = "openai/gpt-4o-mini";
    process.env.LLM_FAILOVER_COOLDOWN_MS = "300000";
    resetProviderFailoverState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetProviderFailoverState();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    while (tempRoots.length > 0) {
      const dir = tempRoots.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails over from Gemini to OpenRouter on HTTP 429 and prefers OpenRouter during cooldown", async () => {
    const { ctx, tmpRoot } = createTempToolContext();
    tempRoots.push(tmpRoot);

    const calledUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const urlStr = String(url);
      calledUrls.push(urlStr);
      if (urlStr.includes("generativelanguage.googleapis.com")) {
        return new Response(JSON.stringify({ error: { code: 429, message: "Quota exceeded" } }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  summary: "Kế hoạch từ OpenRouter",
                  targetFiles: ["src/config/branding.ts"],
                  blockedRequests: [],
                  steps: ["Sửa branding.ts"],
                  assistantMessage: "Đã lập kế hoạch qua OpenRouter.",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await runInspectionAndPlan({
      prompt: "Đổi màu thương hiệu sang xanh ngọc",
      requestedProvider: "gemini",
      ctx,
    });

    expect(res.provider).toBe("openai");
    expect(res.plan.targetFiles).toEqual(["src/config/branding.ts"]);
    expect(calledUrls.some((u) => u.includes("generativelanguage.googleapis.com"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("openrouter.ai/api/v1/chat/completions"))).toBe(true);
    expect(resolveProviderChain("gemini")).toEqual(["openai", "gemini"]);

    const audit = readAuditLog(ctx.sessionId, 50, ctx.workspacePath);
    expect(audit.some((e) => e.action === "PROVIDER_FAILOVER")).toBe(true);
  });

  it("fails over from OpenRouter to Gemini on HTTP 402/429 and prefers Gemini during cooldown", async () => {
    const { ctx, tmpRoot } = createTempToolContext();
    tempRoots.push(tmpRoot);

    const calledUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const urlStr = String(url);
      calledUrls.push(urlStr);
      if (urlStr.includes("openrouter.ai")) {
        return new Response(JSON.stringify({ error: { code: 402, message: "Insufficient credits" } }), {
          status: 402,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  {
                    text: JSON.stringify({
                      summary: "Kế hoạch từ Gemini",
                      targetFiles: ["src/config/branding.ts"],
                      blockedRequests: [],
                      steps: ["Sửa branding.ts"],
                      assistantMessage: "Đã lập kế hoạch qua Gemini.",
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await runInspectionAndPlan({
      prompt: "Đổi màu thương hiệu sang tím",
      requestedProvider: "openai",
      ctx,
    });

    expect(res.provider).toBe("gemini");
    expect(res.plan.targetFiles).toEqual(["src/config/branding.ts"]);
    expect(calledUrls.some((u) => u.includes("openrouter.ai/api/v1/chat/completions"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("generativelanguage.googleapis.com"))).toBe(true);
    expect(resolveProviderChain("openai")).toEqual(["gemini", "openai"]);

    const audit = readAuditLog(ctx.sessionId, 50, ctx.workspacePath);
    expect(audit.some((e) => e.action === "PROVIDER_FAILOVER")).toBe(true);
  });

  it("falls back to mock when both Gemini and OpenRouter fail under auto mode", async () => {
    const { ctx, tmpRoot } = createTempToolContext();
    tempRoots.push(tmpRoot);

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(JSON.stringify({ error: { message: "Rate limit" } }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      });
    });

    const res = await runInspectionAndPlan({
      prompt: "Đổi màu thương hiệu sang xanh ngọc",
      requestedProvider: "auto",
      ctx,
    });

    expect(res.provider).toBe("mock");
    expect(res.assistantMessage).toContain("Chuyển sang Mock Agent");
  });
});
