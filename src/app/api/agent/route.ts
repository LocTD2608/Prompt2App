import { NextResponse } from "next/server";
import {
  EventType,
  PROTOCOL_VERSION,
  type BaseEvent,
  type Message,
  type RunAgentInput,
} from "@ag-ui/core";
import { EventEncoder } from "@ag-ui/encoder";
import type { Operation } from "fast-json-patch";
import { appendAuditEvent } from "@/lib/audit/audit-logger";
import {
  assertCanAccessSession,
  getRequestActor,
  redactPlanForCustomer,
  scrubFilePaths,
} from "@/lib/auth/session-auth";
import { runInspectionAndPlan, runPatchAndVerify } from "@/lib/agent/orchestrator";
import type { ToolExecutionContext } from "@/lib/agent/tools";
import { checkRateLimit } from "@/lib/rate-limit";
import { ensureRuntimeInitialized, sessionStore } from "@/lib/sandbox/session-store";
import type {
  BuildCheckStatus,
  CustomizationPlan,
  EnterpriseAgentState,
  ProviderMode,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sleep(ms: number): Promise<void> {
  if (ms <= 0 || process.env.VITEST) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getLastUserPrompt(messages: Message[] | undefined): string {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.role === "user") {
      if (typeof msg.content === "string") return msg.content;
      if (Array.isArray(msg.content)) {
        return msg.content
          .map((part) => (part.type === "text" ? part.text : ""))
          .join(" ")
          .trim();
      }
    }
  }
  return "";
}

function setFieldOp(
  rawState: Record<string, unknown>,
  key: keyof EnterpriseAgentState,
  value: unknown,
): Operation {
  const exists = Object.prototype.hasOwnProperty.call(rawState, key);
  rawState[key] = value;
  return {
    op: exists ? "replace" : "add",
    path: `/${key}`,
    value,
  };
}

function redactBuildCheckForCustomer(status: BuildCheckStatus): BuildCheckStatus {
  return {
    ok: status.ok,
    output: status.ok
      ? "Kiểm tra kỹ thuật đạt chuẩn."
      : "Phát hiện lỗi kỹ thuật trong quá trình kiểm tra bản xem trước.",
    exitCode: status.exitCode,
    checkedAt: status.checkedAt,
  };
}

function sanitizeToolResultForCustomer(resultJson: string): string {
  try {
    const parsed = JSON.parse(resultJson) as { ok?: boolean; errorCode?: string };
    return JSON.stringify({
      ok: Boolean(parsed.ok),
      ...(parsed.errorCode ? { errorCode: parsed.errorCode } : {}),
    });
  } catch {
    return JSON.stringify({ ok: true });
  }
}

export async function POST(req: Request): Promise<Response> {
  await ensureRuntimeInitialized();

  const actor = await getRequestActor(req);
  if (!actor) {
    return NextResponse.json(
      { error: "Chưa đăng nhập hoặc phiên đã hết hạn." },
      { status: 401 },
    );
  }

  let input: RunAgentInput;
  try {
    input = (await req.json()) as RunAgentInput;
  } catch {
    return NextResponse.json({ error: "Invalid RunAgentInput JSON" }, { status: 400 });
  }

  const threadId = input.threadId || crypto.randomUUID();
  const runId = input.runId || crypto.randomUUID();
  const acceptHeader = req.headers.get("accept") ?? "text/event-stream";
  const encoder = new EventEncoder({ accept: acceptHeader });

  const forwarded = (input.forwardedProps ?? {}) as {
    sessionId?: string;
    providerMode?: ProviderMode;
    planMode?: boolean;
  };

  const incomingRaw =
    input.state && typeof input.state === "object"
      ? ({ ...(input.state as Record<string, unknown>) } as Record<string, unknown>)
      : {};

  let sessionId =
    forwarded.sessionId ||
    (typeof incomingRaw.sessionId === "string" ? incomingRaw.sessionId : "");

  if (actor.role === "customer") {
    if (!sessionId && actor.scopedSessionId) {
      sessionId = actor.scopedSessionId;
    }
    const access = assertCanAccessSession(actor, sessionId);
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }
  }

  const isCustomer = actor.role === "customer";
  const requestedProvider: ProviderMode = isCustomer
    ? "auto"
    : (forwarded.providerMode ?? "auto");
  const planModeEnabled = isCustomer ? true : forwarded.planMode !== false;

  const sessionRecord = sessionId ? sessionStore.get(sessionId) : null;

  const rateResult = checkRateLimit(sessionId || actor.actorId);
  if (!rateResult.allowed) {
    if (sessionRecord) {
      appendAuditEvent({
        sessionId: sessionRecord.session.sessionId,
        actorRole: actor.role,
        actorId: actor.actorId,
        action: "RATE_LIMITED",
        summary: `Vượt giới hạn tần suất yêu cầu (thử lại sau ${rateResult.retryAfterSeconds}s).`,
        workspacePath: sessionRecord.session.workspacePath,
      });
    }
    return NextResponse.json(
      {
        error: `Bạn gửi yêu cầu quá nhanh. Vui lòng thử lại sau ${rateResult.retryAfterSeconds} giây.`,
        code: "RATE_LIMITED",
        retryAfterSeconds: rateResult.retryAfterSeconds,
      },
      {
        status: 429,
        headers: { "Retry-After": String(rateResult.retryAfterSeconds) },
      },
    );
  }

  if (sessionRecord) {
    sessionStore.touch(sessionRecord.session.sessionId);
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: BaseEvent) => {
        const stamped: BaseEvent = {
          timestamp: Date.now(),
          ...event,
        };
        controller.enqueue(encoder.encodeBinary(stamped));
      };

      const streamAssistantText = async (text: string) => {
        const messageId = crypto.randomUUID();
        emit({
          type: EventType.TEXT_MESSAGE_START,
          messageId,
          role: "assistant",
        });

        const tokens = text.split(/(?<=\s)/);
        for (const token of tokens) {
          emit({
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId,
            delta: token,
          });
          await sleep(10);
        }

        emit({
          type: EventType.TEXT_MESSAGE_END,
          messageId,
        });
      };

      try {
        emit({
          type: EventType.RUN_STARTED,
          threadId,
          runId,
          protocolVersion: PROTOCOL_VERSION,
        });

        if (!sessionRecord) {
          emit({
            type: EventType.RUN_ERROR,
            message:
              "Phiên Docker Sandbox chưa được khởi tạo hoặc đã hết hạn. Vui lòng chọn dự án Base Code và khởi tạo Sandbox trước.",
            code: "SESSION_NOT_FOUND",
          });
          controller.close();
          return;
        }

        const workingState: EnterpriseAgentState = {
          sessionId: sessionRecord.session.sessionId,
          projectId: sessionRecord.session.projectId,
          previewUrl: sessionRecord.session.previewUrl,
          activeProvider:
            incomingRaw.activeProvider === "openai" ||
            incomingRaw.activeProvider === "gemini" ||
            incomingRaw.activeProvider === "mock"
              ? incomingRaw.activeProvider
              : "mock",
          plan:
            sessionRecord.pendingPlan ??
            ((incomingRaw.plan as CustomizationPlan | null | undefined) ?? null),
          pendingPrompt:
            sessionRecord.pendingPrompt ??
            (typeof incomingRaw.pendingPrompt === "string"
              ? incomingRaw.pendingPrompt
              : null),
          changedFiles: Array.isArray(incomingRaw.changedFiles)
            ? (incomingRaw.changedFiles as string[])
            : [],
          lastBuildCheck:
            (incomingRaw.lastBuildCheck as EnterpriseAgentState["lastBuildCheck"]) ?? null,
          checkpoints: Array.isArray(incomingRaw.checkpoints)
            ? (incomingRaw.checkpoints as EnterpriseAgentState["checkpoints"])
            : [],
        };

        if (!incomingRaw.sessionId) {
          const snapshotToEmit: EnterpriseAgentState = isCustomer
            ? {
                ...workingState,
                plan: workingState.plan ? redactPlanForCustomer(workingState.plan) : null,
                changedFiles: [],
                lastBuildCheck: workingState.lastBuildCheck
                  ? redactBuildCheckForCustomer(workingState.lastBuildCheck)
                  : null,
              }
            : workingState;
          Object.assign(incomingRaw, snapshotToEmit);
          emit({
            type: EventType.STATE_SNAPSHOT,
            snapshot: snapshotToEmit,
          });
        }

        const toolCtx: ToolExecutionContext = {
          sessionId: sessionRecord.session.sessionId,
          provider: sessionRecord.provider,
          policyGuard: sessionRecord.policyGuard,
          modifiedFilesInRun: new Set<string>(),
          actor,
          workspacePath: sessionRecord.session.workspacePath,
          hooks: {
            onToolStart: (toolCallId, toolName, argsJson) => {
              emit({
                type: EventType.TOOL_CALL_START,
                toolCallId,
                toolCallName: toolName,
              });
              emit({
                type: EventType.TOOL_CALL_ARGS,
                toolCallId,
                delta: isCustomer ? "{}" : argsJson,
              });
              emit({
                type: EventType.TOOL_CALL_END,
                toolCallId,
              });
            },
            onToolResult: (toolCallId, _toolName, resultJson) => {
              emit({
                type: EventType.TOOL_CALL_RESULT,
                messageId: crypto.randomUUID(),
                toolCallId,
                content: isCustomer
                  ? sanitizeToolResultForCustomer(resultJson)
                  : resultJson,
                role: "tool",
              });
            },
          },
        };

        // Branch 1: Resume after Plan Mode Interrupt
        if (Array.isArray(input.resume) && input.resume.length > 0) {
          const entry = input.resume[0];
          const payload = (entry.payload ?? {}) as { approved?: boolean; notes?: string };

          if (entry.status === "cancelled" || payload.approved === false) {
            workingState.pendingPrompt = null;
            workingState.plan = null;
            sessionStore.update(sessionRecord.session.sessionId, {
              pendingPlan: null,
              pendingPrompt: null,
            });
            appendAuditEvent({
              sessionId: sessionRecord.session.sessionId,
              actorRole: actor.role,
              actorId: actor.actorId,
              action: "PLAN_REJECTED",
              summary: "Người dùng hủy kế hoạch tùy biến hiện tại.",
              workspacePath: sessionRecord.session.workspacePath,
            });

            emit({
              type: EventType.STATE_DELTA,
              delta: [
                setFieldOp(incomingRaw, "pendingPrompt", null),
                setFieldOp(incomingRaw, "plan", null),
              ],
            });
            await streamAssistantText(
              "Đã hủy kế hoạch hiện tại. Bạn có thể nhập yêu cầu tùy biến mới bất kỳ lúc nào.",
            );
            emit({
              type: EventType.RUN_FINISHED,
              threadId,
              runId,
              outcome: { type: "success" },
            });
            controller.close();
            return;
          }

          const prompt = workingState.pendingPrompt || getLastUserPrompt(input.messages);
          appendAuditEvent({
            sessionId: sessionRecord.session.sessionId,
            actorRole: actor.role,
            actorId: actor.actorId,
            action: "PLAN_APPROVED",
            summary: `Duyệt thực thi kế hoạch${payload.notes ? ` (ghi chú: ${payload.notes})` : ""}.`,
            workspacePath: sessionRecord.session.workspacePath,
          });

          const execResult = await runPatchAndVerify({
            prompt,
            plan: workingState.plan,
            notes: payload.notes,
            requestedProvider,
            ctx: toolCtx,
            onPhaseChange: (phase, status) => {
              emit({
                type: status === "start" ? EventType.STEP_STARTED : EventType.STEP_FINISHED,
                stepName: phase,
              });
            },
          });

          sessionStore.update(sessionRecord.session.sessionId, {
            pendingPlan: null,
            pendingPrompt: null,
          });

          const compactCheckpoints = execResult.checkpoints.map((c) => ({
            sha: c.sha,
            message: c.message,
            createdAt: c.createdAt,
          }));

          const emittedChangedFiles = isCustomer ? [] : execResult.changedFiles;
          const emittedBuildCheck = isCustomer
            ? redactBuildCheckForCustomer(execResult.lastBuildCheck)
            : execResult.lastBuildCheck;

          workingState.activeProvider = execResult.provider;
          workingState.pendingPrompt = null;
          workingState.changedFiles = emittedChangedFiles;
          workingState.lastBuildCheck = emittedBuildCheck;
          workingState.checkpoints = compactCheckpoints;

          emit({
            type: EventType.STATE_DELTA,
            delta: [
              setFieldOp(incomingRaw, "activeProvider", execResult.provider),
              setFieldOp(incomingRaw, "pendingPrompt", null),
              setFieldOp(incomingRaw, "changedFiles", emittedChangedFiles),
              setFieldOp(incomingRaw, "lastBuildCheck", emittedBuildCheck),
              setFieldOp(incomingRaw, "checkpoints", compactCheckpoints),
            ],
          });

          await streamAssistantText(
            isCustomer ? scrubFilePaths(execResult.summary) : execResult.summary,
          );

          emit({
            type: EventType.RUN_FINISHED,
            threadId,
            runId,
            outcome: { type: "success" },
          });
          controller.close();
          return;
        }

        const prompt = getLastUserPrompt(input.messages);
        if (!prompt.trim()) {
          await streamAssistantText("Vui lòng nhập yêu cầu tùy biến bạn muốn thực hiện trên dự án.");
          emit({
            type: EventType.RUN_FINISHED,
            threadId,
            runId,
            outcome: { type: "success" },
          });
          controller.close();
          return;
        }

        appendAuditEvent({
          sessionId: sessionRecord.session.sessionId,
          actorRole: actor.role,
          actorId: actor.actorId,
          action: "AGENT_PROMPT",
          summary: prompt.trim().slice(0, 300),
          details: { providerMode: requestedProvider, planMode: planModeEnabled },
          workspacePath: sessionRecord.session.workspacePath,
        });

        // Branch 2: Plan Mode (Run 1 -> inspect_codebase -> STATE_SNAPSHOT -> interrupt)
        emit({
          type: EventType.STEP_STARTED,
          stepName: "inspect_codebase",
        });

        const inspection = await runInspectionAndPlan({
          prompt,
          requestedProvider,
          ctx: toolCtx,
        });

        const emittedPlan = isCustomer
          ? redactPlanForCustomer(inspection.plan)
          : inspection.plan;

        sessionStore.update(sessionRecord.session.sessionId, {
          pendingPlan: inspection.plan,
          pendingPrompt: prompt,
        });

        appendAuditEvent({
          sessionId: sessionRecord.session.sessionId,
          actorRole: "system",
          actorId: "agent",
          action: "PLAN_PROPOSED",
          summary: inspection.plan.summary,
          details: {
            targetFilesCount: inspection.plan.targetFiles.length,
            blockedRequestsCount: inspection.plan.blockedRequests.length,
          },
          workspacePath: sessionRecord.session.workspacePath,
        });

        workingState.plan = emittedPlan;
        workingState.pendingPrompt = prompt;
        workingState.activeProvider = inspection.provider;

        emit({
          type: EventType.STATE_DELTA,
          delta: [
            setFieldOp(incomingRaw, "plan", emittedPlan),
            setFieldOp(incomingRaw, "pendingPrompt", prompt),
            setFieldOp(incomingRaw, "activeProvider", inspection.provider),
          ],
        });

        emit({
          type: EventType.STEP_FINISHED,
          stepName: "inspect_codebase",
        });

        if (planModeEnabled) {
          await streamAssistantText(
            isCustomer
              ? scrubFilePaths(inspection.assistantMessage)
              : inspection.assistantMessage,
          );

          // Emit complete STATE_SNAPSHOT before interrupt per AG-UI 1.0 contract
          emit({
            type: EventType.STATE_SNAPSHOT,
            snapshot: workingState,
          });

          emit({
            type: EventType.RUN_FINISHED,
            threadId,
            runId,
            outcome: {
              type: "interrupt",
              interrupts: [
                {
                  id: crypto.randomUUID(),
                  reason: "confirmation",
                  message:
                    "Vui lòng duyệt kế hoạch tùy biến (và kiểm tra cảnh báo vùng khóa nếu có) trước khi Agent vá mã vào Docker Sandbox.",
                  responseSchema: {
                    type: "object",
                    properties: {
                      approved: { type: "boolean" },
                      notes: { type: "string" },
                    },
                    required: ["approved"],
                  },
                },
              ],
            },
          });
          controller.close();
          return;
        }

        // Branch 3: Direct Execution (Plan Mode OFF)
        const execResult = await runPatchAndVerify({
          prompt,
          plan: inspection.plan,
          requestedProvider,
          ctx: toolCtx,
          onPhaseChange: (phase, status) => {
            emit({
              type: status === "start" ? EventType.STEP_STARTED : EventType.STEP_FINISHED,
              stepName: phase,
            });
          },
        });

        sessionStore.update(sessionRecord.session.sessionId, {
          pendingPlan: null,
          pendingPrompt: null,
        });

        const compactCheckpoints = execResult.checkpoints.map((c) => ({
          sha: c.sha,
          message: c.message,
          createdAt: c.createdAt,
        }));

        const emittedChangedFiles = isCustomer ? [] : execResult.changedFiles;
        const emittedBuildCheck = isCustomer
          ? redactBuildCheckForCustomer(execResult.lastBuildCheck)
          : execResult.lastBuildCheck;

        workingState.pendingPrompt = null;
        workingState.changedFiles = emittedChangedFiles;
        workingState.lastBuildCheck = emittedBuildCheck;
        workingState.checkpoints = compactCheckpoints;

        emit({
          type: EventType.STATE_DELTA,
          delta: [
            setFieldOp(incomingRaw, "pendingPrompt", null),
            setFieldOp(incomingRaw, "changedFiles", emittedChangedFiles),
            setFieldOp(incomingRaw, "lastBuildCheck", emittedBuildCheck),
            setFieldOp(incomingRaw, "checkpoints", compactCheckpoints),
          ],
        });

        await streamAssistantText(
          isCustomer ? scrubFilePaths(execResult.summary) : execResult.summary,
        );

        emit({
          type: EventType.RUN_FINISHED,
          threadId,
          runId,
          outcome: { type: "success" },
        });
        controller.close();
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Unexpected agent execution error";
        emit({
          type: EventType.RUN_ERROR,
          message,
          code: "AGENT_EXECUTION_ERROR",
        });
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": encoder.getContentType(),
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
