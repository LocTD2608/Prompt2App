import { appendAuditEvent } from "../audit/audit-logger";
import type {
  BuildCheckStatus,
  CheckpointInfo,
  CustomizationPlan,
  ProviderMode,
  ResolvedProvider,
} from "../types";
import {
  parseLlmPlanResponse,
  resolveActiveProvider,
  runGeminiToolLoop,
  runMockExecution,
  runMockPlanGeneration,
  runOpenAiToolLoop,
} from "./providers";
import { executeAgentTool, type ToolExecutionContext } from "./tools";

export interface PlanPhaseResult {
  provider: ResolvedProvider;
  plan: CustomizationPlan;
  assistantMessage: string;
}

export interface ExecutionPhaseResult {
  provider: ResolvedProvider;
  changedFiles: string[];
  lastBuildCheck: BuildCheckStatus;
  checkpoints: CheckpointInfo[];
  summary: string;
}

const MAX_AUTO_FIX_ROUNDS = 2;

export async function runInspectionAndPlan(options: {
  prompt: string;
  requestedProvider: ProviderMode;
  ctx: ToolExecutionContext;
}): Promise<PlanPhaseResult> {
  const { prompt, requestedProvider, ctx } = options;
  const activeProvider = resolveActiveProvider(requestedProvider);
  const manifest = ctx.policyGuard.getManifest();

  if (activeProvider === "mock") {
    const result = await runMockPlanGeneration(prompt, ctx);
    return {
      provider: "mock",
      plan: result.plan,
      assistantMessage: result.assistantMessage,
    };
  }

  const systemPrompt = [
    "Bạn là Enterprise Codebase Customization Agent vận hành theo chuẩn AG-UI 1.0.",
    `Dự án: ${manifest.name} (${manifest.projectId}).`,
    `Vùng ĐƯỢC SỬA (editableGlobs): ${manifest.permissions.editableGlobs.join(", ")}.`,
    `Vùng KHÓA CỨNG (lockedGlobs): ${manifest.permissions.lockedGlobs.join(", ")}.`,
    "Nhiệm vụ ở pha này (CHỈ KHÁM PHÁ & LẬP KẾ HOẠCH — KHÔNG GỌI patch_file):",
    "1. Dùng list_files, search_code, read_file để tìm chính xác các tệp liên quan đến yêu cầu khách hàng.",
    "2. Tách rõ các tệp nằm trong editableGlobs (targetFiles) và các yêu cầu chạm vùng lockedGlobs (blockedRequests).",
    '3. Trả lời bằng một khối JSON duy nhất dạng: {"summary":"...","targetFiles":[...],"blockedRequests":[{"path":"...","reason":"..."}],"steps":[...],"assistantMessage":"..."} bằng tiếng Việt.',
  ].join("\n");

  try {
    const rawText =
      activeProvider === "openai"
        ? await runOpenAiToolLoop({
            systemPrompt,
            userPrompt: prompt,
            allowedTools: ["list_files", "search_code", "read_file"],
            ctx,
            maxTurns: 6,
          })
        : await runGeminiToolLoop({
            systemPrompt,
            userPrompt: prompt,
            allowedTools: ["list_files", "search_code", "read_file"],
            ctx,
            maxTurns: 6,
          });

    const parsed = parseLlmPlanResponse(rawText, ctx);
    return {
      provider: activeProvider,
      plan: parsed.plan,
      assistantMessage: parsed.assistantMessage,
    };
  } catch (err) {
    // Graceful fallback to mock only if requestedProvider === "auto"
    if (requestedProvider === "auto") {
      const fallback = await runMockPlanGeneration(prompt, ctx);
      return {
        provider: "mock",
        plan: fallback.plan,
        assistantMessage: `(Chuyển sang Mock Agent do LLM lỗi: ${err instanceof Error ? err.message : "unknown"})\n\n${fallback.assistantMessage}`,
      };
    }
    throw err;
  }
}

export async function runPatchAndVerify(options: {
  prompt: string;
  plan: CustomizationPlan | null;
  notes?: string;
  requestedProvider: ProviderMode;
  ctx: ToolExecutionContext;
  onPhaseChange?: (phase: "apply_patches" | "verify_in_sandbox", status: "start" | "finish") => void;
}): Promise<ExecutionPhaseResult> {
  const { prompt, plan, notes, requestedProvider, ctx, onPhaseChange } = options;
  const activeProvider = resolveActiveProvider(requestedProvider);
  const manifest = ctx.policyGuard.getManifest();

  let executionSummary = "";

  onPhaseChange?.("apply_patches", "start");
  try {
    if (activeProvider === "mock") {
      const mockRes = await runMockExecution(prompt, plan, notes, ctx);
      executionSummary = mockRes.summary;
    } else {
      const systemPrompt = [
        "Bạn là Enterprise Codebase Customization Agent đang ở pha THỰC THI VÁ MÃ NGUỒN.",
        `Vùng ĐƯỢC SỬA (editableGlobs): ${manifest.permissions.editableGlobs.join(", ")}.`,
        `Vùng KHÓA CỨNG (lockedGlobs): ${manifest.permissions.lockedGlobs.join(", ")}.`,
        "Quy tắc bắt buộc:",
        "- Chỉ chỉnh sửa tệp vùng Mở bằng patch_file với searchBlock khớp chính xác.",
        "- Tuyệt đối không cố sửa tệp thuộc lockedGlobs; nếu patch_file trả về POLICY_DENIED hãy báo cáo rõ ràng cho khách.",
        "- Đọc lại tệp bằng read_file trước khi gọi patch_file để đảm bảo khớp chính xác.",
        "- Trả về tóm tắt tiếng Việt ngắn gọn những gì đã sửa.",
      ].join("\n");

      const userPrompt = [
        `Yêu cầu khách hàng: ${prompt}`,
        plan ? `Kế hoạch đã duyệt: ${JSON.stringify(plan)}` : "",
        notes ? `Ghi chú bổ sung từ khách: ${notes}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      executionSummary =
        activeProvider === "openai"
          ? await runOpenAiToolLoop({
              systemPrompt,
              userPrompt,
              allowedTools: ["list_files", "search_code", "read_file", "patch_file"],
              ctx,
              maxTurns: 8,
            })
          : await runGeminiToolLoop({
              systemPrompt,
              userPrompt,
              allowedTools: ["list_files", "search_code", "read_file", "patch_file"],
              ctx,
              maxTurns: 8,
            });
    }
  } finally {
    onPhaseChange?.("apply_patches", "finish");
  }

  // Phase 2: Build verification inside Docker Sandbox + up to 2 auto-fix retries
  onPhaseChange?.("verify_in_sandbox", "start");
  let lastBuildCheck: BuildCheckStatus = {
    ok: true,
    output: "Skipped build check (no files modified).",
    exitCode: 0,
    checkedAt: Date.now(),
  };

  try {
    if (ctx.modifiedFilesInRun.size > 0) {
      let attempt = 0;
      while (attempt <= MAX_AUTO_FIX_ROUNDS) {
        const buildRes = await executeAgentTool(ctx, "run_build_check", {});
        const ok = Boolean(buildRes.ok);
        const output = String(buildRes.output ?? "");
        const exitCode = typeof buildRes.exitCode === "number" ? buildRes.exitCode : ok ? 0 : 1;

        lastBuildCheck = {
          ok,
          output,
          exitCode,
          checkedAt: Date.now(),
        };

        if (ok || attempt >= MAX_AUTO_FIX_ROUNDS) {
          break;
        }

        // Auto-fix round (for LLM providers, ask model to diagnose stderr and patch)
        attempt += 1;
        if (activeProvider !== "mock") {
          const fixSystemPrompt =
            "Build trong Docker Sandbox bị lỗi. Hãy đọc lỗi, dùng read_file và patch_file (chỉ trong vùng editableGlobs) để sửa dứt điểm lỗi biên dịch/typecheck.";
          const fixUserPrompt = `Kết quả run_build_check thất bại (vòng tự sửa ${attempt}/${MAX_AUTO_FIX_ROUNDS}):\n\n${output}`;

          if (activeProvider === "openai") {
            await runOpenAiToolLoop({
              systemPrompt: fixSystemPrompt,
              userPrompt: fixUserPrompt,
              allowedTools: ["read_file", "patch_file"],
              ctx,
              maxTurns: 4,
            });
          } else {
            await runGeminiToolLoop({
              systemPrompt: fixSystemPrompt,
              userPrompt: fixUserPrompt,
              allowedTools: ["read_file", "patch_file"],
              ctx,
              maxTurns: 4,
            });
          }
        } else {
          break;
        }
      }
    }
  } finally {
    onPhaseChange?.("verify_in_sandbox", "finish");
  }

  // Create Git Checkpoint if files changed and build policy allows
  const shouldCheckpoint =
    ctx.modifiedFilesInRun.size > 0 &&
    (lastBuildCheck.ok || !manifest.git.requireBuildPassBeforeCheckpoint);

  if (shouldCheckpoint) {
    const shortMsg = prompt.replace(/[\r\n]+/g, " ").trim().slice(0, 72);
    const ckpt = await ctx.provider.createCheckpoint(
      ctx.sessionId,
      `feat(custom): ${shortMsg || "apply customization"}`,
    );
    appendAuditEvent({
      sessionId: ctx.sessionId,
      actorRole: ctx.actor?.role ?? "system",
      actorId: ctx.actor?.actorId ?? "agent",
      action: "CHECKPOINT_CREATED",
      summary: `Tạo Git Checkpoint ${ckpt.sha.slice(0, 7)}: ${ckpt.message}`,
      details: { sha: ckpt.sha, changedFiles: ckpt.changedFiles },
      workspacePath: ctx.workspacePath,
    });
  }

  const [changedFiles, checkpoints] = await Promise.all([
    ctx.provider.getChangedFiles(ctx.sessionId),
    ctx.provider.listCheckpoints(ctx.sessionId),
  ]);

  const statusLine =
    ctx.modifiedFilesInRun.size === 0
      ? "Không phát sinh thay đổi mã nguồn."
      : lastBuildCheck.ok
        ? `Kiểm tra build trong Docker Sandbox: ĐẠT (exit 0). Đã tự động lưu Git Checkpoint (${checkpoints[0]?.sha.slice(0, 7) ?? "HEAD"}).`
        : `Cảnh báo: Kiểm tra build trong Docker Sandbox THẤT BẠI (exit ${lastBuildCheck.exitCode}). Chưa tạo Checkpoint vì requireBuildPassBeforeCheckpoint=true.`;

  return {
    provider: activeProvider,
    changedFiles,
    lastBuildCheck,
    checkpoints,
    summary: `${executionSummary}\n\n${statusLine}`,
  };
}
