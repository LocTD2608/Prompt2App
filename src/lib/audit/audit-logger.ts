import fs from "node:fs";
import path from "node:path";
import type { ActorRole } from "../auth/token";
import type { AuditAction, AuditEntry } from "../types";

const SENSITIVE_KEY_RE = /(token|secret|password|apikey|api_key|authorization|cookie)/i;

function sanitizeSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || "default";
}

function resolveSandboxRoot(): string {
  const configured = process.env.SANDBOX_ROOT?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  return path.resolve(process.cwd(), ".sandboxes");
}

export function resolveAuditFilePath(sessionId: string, workspacePath?: string): string {
  if (workspacePath && workspacePath.trim()) {
    return path.join(path.dirname(path.resolve(workspacePath)), "audit.jsonl");
  }
  return path.join(resolveSandboxRoot(), sanitizeSlug(sessionId), "audit.jsonl");
}

export function redactSensitiveString(input: string): string {
  return input
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, "[REDACTED_KEY]")
    .replace(/\b(AIza[0-9A-Za-z_-]{12,})\b/g, "[REDACTED_KEY]")
    .replace(/\b(AQ\.[A-Za-z0-9._-]{16,})\b/g, "[REDACTED_KEY]")
    .replace(/\b(ghp_[0-9A-Za-z]{12,})\b/g, "[REDACTED_TOKEN]")
    .replace(/\b(github_pat_[0-9A-Za-z_]{12,})\b/g, "[REDACTED_TOKEN]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED_TOKEN]");
}

export function redactSensitiveValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[TRUNCATED]";
  if (typeof value === "string") {
    const redacted = redactSensitiveString(value);
    return redacted.length > 500 ? `${redacted.slice(0, 500)}...[truncated]` : redacted;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactSensitiveValue(item, depth + 1));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = redactSensitiveValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function appendAuditEvent(params: {
  sessionId: string;
  actorRole: ActorRole | "system";
  actorId: string;
  action: AuditAction;
  summary: string;
  details?: Record<string, unknown>;
  workspacePath?: string;
}): AuditEntry | null {
  try {
    const now = Date.now();
    const entry: AuditEntry = {
      timestamp: now,
      isoTime: new Date(now).toISOString(),
      sessionId: params.sessionId,
      actorRole: params.actorRole,
      actorId: params.actorId,
      action: params.action,
      summary: redactSensitiveString(params.summary),
      ...(params.details
        ? { details: redactSensitiveValue(params.details) as Record<string, unknown> }
        : {}),
    };

    const filePath = resolveAuditFilePath(params.sessionId, params.workspacePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, "utf8");
    return entry;
  } catch {
    return null;
  }
}

export function readRawAuditLog(sessionId: string, workspacePath?: string): string {
  const filePath = resolveAuditFilePath(sessionId, workspacePath);
  if (!fs.existsSync(filePath)) return "";
  return fs.readFileSync(filePath, "utf8");
}

export function readAuditLog(
  sessionId: string,
  limit = 200,
  workspacePath?: string,
): AuditEntry[] {
  const raw = readRawAuditLog(sessionId, workspacePath);
  if (!raw.trim()) return [];
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const sliced = limit > 0 ? lines.slice(-limit) : lines;
  const entries: AuditEntry[] = [];
  for (const line of sliced) {
    try {
      entries.push(JSON.parse(line) as AuditEntry);
    } catch {
      // Ignore malformed line
    }
  }
  return entries;
}

export function summarizeAuditLogMarkdown(
  sessionId: string,
  workspacePath?: string,
): string {
  const entries = readAuditLog(sessionId, 500, workspacePath);
  if (entries.length === 0) {
    return "";
  }

  const counts = new Map<string, number>();
  let policyDeniedCount = 0;
  let buildChecks = 0;
  let checkpoints = 0;

  for (const e of entries) {
    counts.set(e.action, (counts.get(e.action) ?? 0) + 1);
    if (e.action === "POLICY_DENIED") policyDeniedCount += 1;
    if (e.action === "BUILD_CHECK") buildChecks += 1;
    if (e.action === "CHECKPOINT_CREATED") checkpoints += 1;
  }

  const recentHighlights = entries
    .filter((e) =>
      [
        "SESSION_CREATED",
        "AGENT_PROMPT",
        "PLAN_APPROVED",
        "POLICY_DENIED",
        "BUILD_CHECK",
        "CHECKPOINT_CREATED",
        "CHECKPOINT_ROLLBACK",
        "CUSTOMER_APPROVED",
        "ADMIN_EXPORTED",
      ].includes(e.action),
    )
    .slice(-12)
    .map((e) => `- \`${e.isoTime}\` [${e.actorRole}:${e.actorId}] **${e.action}**: ${e.summary}`);

  return [
    `## Audit Summary`,
    ``,
    `- **Total Events:** ${entries.length}`,
    `- **PolicyGuard Blocked Attempts:** ${policyDeniedCount}`,
    `- **Sandbox Build Checks:** ${buildChecks}`,
    `- **Git Checkpoints:** ${checkpoints}`,
    ``,
    ...recentHighlights,
    ``,
  ].join("\n");
}
