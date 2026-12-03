import { appendAuditEvent } from "../audit/audit-logger";
import type { AuthActor } from "../auth/token";
import type { PolicyGuard } from "../policy/policy-guard";
import type { SandboxProvider } from "../sandbox/types";
import { PolicyDeniedError } from "../sandbox/workspace-fs";

export type AgentToolName =
  | "list_files"
  | "search_code"
  | "read_file"
  | "patch_file"
  | "run_build_check";

export interface AgentToolDefinition {
  name: AgentToolName;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const AGENT_TOOL_DEFINITIONS: AgentToolDefinition[] = [
  {
    name: "list_files",
    description:
      "Liệt kê cây tệp trong workspace sandbox kèm trạng thái quyền [EDITABLE] hoặc [LOCKED]. Tự động ẩn tệp bí mật.",
    parameters: {
      type: "object",
      properties: {
        dir: {
          type: "string",
          description: 'Thư mục tương đối cần liệt kê (mặc định ".").',
        },
      },
    },
  },
  {
    name: "search_code",
    description:
      "Tìm kiếm chuỗi văn bản trong mã nguồn sandbox (bỏ qua các tệp bí mật trong hiddenFromReadGlobs).",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Chuỗi cần tìm kiếm trong mã nguồn.",
        },
        maxResults: {
          type: "number",
          description: "Số lượng kết quả tối đa (mặc định 25).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "read_file",
    description:
      "Đọc nội dung tệp trong workspace (tối đa 250 dòng mỗi lần). Cho phép đọc tệp LOCKED để hiểu ngữ cảnh nhưng chặn tệp HIDDEN.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Đường dẫn tương đối tới tệp.",
        },
        startLine: {
          type: "number",
          description: "Dòng bắt đầu (từ 1).",
        },
        endLine: {
          type: "number",
          description: "Dòng kết thúc (tối đa startLine + 249).",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "patch_file",
    description:
      "Vá cục bộ tệp trong vùng [EDITABLE] thông qua PolicyGuard. Khớp chính xác searchBlock và thay bằng replaceBlock.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Đường dẫn tương đối tới tệp thuộc editableGlobs.",
        },
        searchBlock: {
          type: "string",
          description: "Đoạn mã nguồn hiện có cần thay thế (khớp duy nhất; để rỗng nếu tạo tệp mới).",
        },
        replaceBlock: {
          type: "string",
          description: "Đoạn mã nguồn mới thay thế.",
        },
      },
      required: ["path", "searchBlock", "replaceBlock"],
    },
  },
  {
    name: "run_build_check",
    description:
      "Chạy lệnh kiểm tra typecheck/build cố định từ Policy Manifest bên trong Docker Sandbox Container.",
    parameters: {
      type: "object",
      properties: {},
    },
  },
];

export interface ToolCallLifecycleHooks {
  onToolStart?: (toolCallId: string, toolName: AgentToolName, argsJson: string) => void;
  onToolResult?: (toolCallId: string, toolName: AgentToolName, resultJson: string) => void;
}

export interface ToolExecutionContext {
  sessionId: string;
  provider: SandboxProvider;
  policyGuard: PolicyGuard;
  modifiedFilesInRun: Set<string>;
  hooks?: ToolCallLifecycleHooks;
  actor?: AuthActor;
  workspacePath?: string;
}

export async function executeAgentTool(
  ctx: ToolExecutionContext,
  toolName: AgentToolName,
  rawArgs: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const toolCallId = crypto.randomUUID();
  const argsJson = JSON.stringify(rawArgs ?? {});
  ctx.hooks?.onToolStart?.(toolCallId, toolName, argsJson);

  let result: Record<string, unknown>;

  try {
    switch (toolName) {
      case "list_files": {
        const dir = typeof rawArgs.dir === "string" && rawArgs.dir.trim() ? rawArgs.dir : ".";
        const entries = await ctx.provider.listFiles(ctx.sessionId, dir);
        result = { ok: true, entries };
        break;
      }

      case "search_code": {
        const query = typeof rawArgs.query === "string" ? rawArgs.query : "";
        const maxResults =
          typeof rawArgs.maxResults === "number" ? rawArgs.maxResults : 25;
        const matches = await ctx.provider.searchCode(ctx.sessionId, query, maxResults);
        result = { ok: true, matches };
        break;
      }

      case "read_file": {
        const filePath = typeof rawArgs.path === "string" ? rawArgs.path : "";
        const startLine =
          typeof rawArgs.startLine === "number" ? rawArgs.startLine : undefined;
        const endLine =
          typeof rawArgs.endLine === "number" ? rawArgs.endLine : undefined;
        const fileData = await ctx.provider.readFile(
          ctx.sessionId,
          filePath,
          startLine,
          endLine,
        );
        result = {
          ok: true,
          path: filePath,
          permission: fileData.permission,
          totalLines: fileData.totalLines,
          content: fileData.content,
        };
        break;
      }

      case "patch_file": {
        const filePath = typeof rawArgs.path === "string" ? rawArgs.path : "";
        const searchBlock = typeof rawArgs.searchBlock === "string" ? rawArgs.searchBlock : "";
        const replaceBlock =
          typeof rawArgs.replaceBlock === "string" ? rawArgs.replaceBlock : "";

        // Explicit PolicyGuard gate before attempting patch
        const preCheck = ctx.policyGuard.assertWritable(filePath);
        if (!preCheck.allowed) {
          result = {
            ok: false,
            path: filePath,
            errorCode: "POLICY_DENIED",
            policyCode: preCheck.code,
            message: preCheck.reason,
          };
          break;
        }

        const maxFiles = ctx.policyGuard.getManifest().permissions.maxChangedFilesPerRun;
        if (
          !ctx.modifiedFilesInRun.has(preCheck.normalizedPath) &&
          ctx.modifiedFilesInRun.size >= maxFiles
        ) {
          result = {
            ok: false,
            path: preCheck.normalizedPath,
            errorCode: "POLICY_DENIED",
            policyCode: "MAX_CHANGED_FILES_EXCEEDED",
            message: `Vượt quá giới hạn maxChangedFilesPerRun (${maxFiles} tệp/lượt).`,
          };
          break;
        }

        const patched = await ctx.provider.patchFile(
          ctx.sessionId,
          filePath,
          searchBlock,
          replaceBlock,
        );
        ctx.modifiedFilesInRun.add(preCheck.normalizedPath);
        result = {
          ok: true,
          path: preCheck.normalizedPath,
          bytesWritten: patched.bytesWritten,
          message: `Đã vá thành công "${preCheck.normalizedPath}" (${patched.bytesWritten} bytes).`,
        };
        break;
      }

      case "run_build_check": {
        const execRes = await ctx.provider.runBuildCheck(ctx.sessionId);
        const combined = [execRes.stdout, execRes.stderr].filter(Boolean).join("\n").trim();
        const truncated =
          combined.length > 4000 ? `${combined.slice(0, 4000)}\n...[truncated]` : combined;
        result = {
          ok: execRes.exitCode === 0,
          exitCode: execRes.exitCode,
          durationMs: execRes.durationMs,
          output: truncated || (execRes.exitCode === 0 ? "Build check passed." : "Build failed."),
        };
        break;
      }

      default: {
        result = {
          ok: false,
          errorCode: "UNKNOWN_TOOL",
          message: `Tool không được hỗ trợ: ${String(toolName)}`,
        };
      }
    }
  } catch (err) {
    if (err instanceof PolicyDeniedError) {
      result = {
        ok: false,
        path: err.normalizedPath,
        errorCode: "POLICY_DENIED",
        policyCode: err.code,
        message: err.message,
      };
    } else {
      result = {
        ok: false,
        errorCode: "TOOL_EXECUTION_ERROR",
        message: err instanceof Error ? err.message : "Unexpected tool error",
      };
    }
  }

  ctx.hooks?.onToolResult?.(toolCallId, toolName, JSON.stringify(result));

  const actorRole = ctx.actor?.role ?? "system";
  const actorId = ctx.actor?.actorId ?? "agent";
  if (result.errorCode === "POLICY_DENIED") {
    appendAuditEvent({
      sessionId: ctx.sessionId,
      actorRole,
      actorId,
      action: "POLICY_DENIED",
      summary: `PolicyGuard từ chối ${toolName} (${String(result.path ?? "")})`,
      details: {
        toolName,
        path: result.path,
        policyCode: result.policyCode,
        message: result.message,
      },
      workspacePath: ctx.workspacePath,
    });
  } else if (toolName === "run_build_check") {
    appendAuditEvent({
      sessionId: ctx.sessionId,
      actorRole,
      actorId,
      action: "BUILD_CHECK",
      summary: result.ok
        ? "Kiểm tra build trong Sandbox đạt chuẩn (exit 0)."
        : `Kiểm tra build thất bại (exit ${String(result.exitCode ?? 1)}).`,
      details: { ok: result.ok, exitCode: result.exitCode },
      workspacePath: ctx.workspacePath,
    });
  } else if (toolName === "patch_file") {
    appendAuditEvent({
      sessionId: ctx.sessionId,
      actorRole,
      actorId,
      action: "TOOL_CALL",
      summary: `Thực thi ${toolName} trên "${String(result.path ?? "")}" (${result.ok ? "OK" : "ERR"})`,
      details: { toolName, ok: result.ok, path: result.path },
      workspacePath: ctx.workspacePath,
    });
  }

  return result;
}
