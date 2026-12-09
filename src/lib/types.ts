import type { ActorRole, AuthActor } from "./auth/token";
import type { PolicyManifest } from "./policy/schema";
import type { CheckpointInfo, ExportResult, FileEntry, SandboxSession } from "./sandbox/types";

export type ApprovalStatus = "editing" | "customer_approved" | "exported";

export type AuditAction =
  | "SESSION_CREATED"
  | "INVITE_ROTATED"
  | "CUSTOMER_INVITE_REDEEMED"
  | "AGENT_PROMPT"
  | "PLAN_PROPOSED"
  | "PLAN_APPROVED"
  | "PLAN_REJECTED"
  | "TOOL_CALL"
  | "POLICY_DENIED"
  | "BUILD_CHECK"
  | "CHECKPOINT_CREATED"
  | "CHECKPOINT_ROLLBACK"
  | "CUSTOMER_APPROVED"
  | "ADMIN_EXPORTED"
  | "SESSION_DESTROYED"
  | "SESSION_REAPED_IDLE"
  | "RATE_LIMITED"
  | "PROVIDER_FAILOVER";

export interface AuditEntry {
  timestamp: number;
  isoTime: string;
  sessionId: string;
  actorRole: ActorRole | "system";
  actorId: string;
  action: AuditAction;
  summary: string;
  details?: Record<string, unknown>;
}

export type ProviderMode = "auto" | "mock" | "openai" | "gemini";
export type ResolvedProvider = "mock" | "openai" | "gemini";

export interface BlockedRequestItem {
  path: string;
  reason: string;
  code?: string;
}

export interface CustomizationPlan {
  summary: string;
  targetFiles: string[];
  blockedRequests: BlockedRequestItem[];
  steps: string[];
}

export interface BuildCheckStatus {
  ok: boolean;
  output: string;
  exitCode?: number;
  checkedAt?: number;
}

export interface EnterpriseAgentState {
  sessionId: string;
  projectId: string;
  previewUrl: string;
  activeProvider: ResolvedProvider;
  plan: CustomizationPlan | null;
  pendingPrompt: string | null;
  changedFiles: string[];
  lastBuildCheck: BuildCheckStatus | null;
  checkpoints: Array<{ sha: string; message: string; createdAt: number }>;
}

export interface ProjectDescriptor {
  projectId: string;
  name: string;
  baseRepoPath: string;
  policyFilePath: string;
  policy: PolicyManifest;
  isSample: boolean;
}

export interface ChatItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
}

export interface StepEntry {
  id: string;
  name: string;
  label: string;
  status: "running" | "done" | "error";
  startedAt: number;
  finishedAt?: number;
}

export interface ToolCallLogItem {
  id: string;
  toolName: string;
  args: string;
  result?: string;
  status: "running" | "done" | "denied" | "error";
  timestamp: number;
}

export interface EventLogItem {
  id: string;
  type: string;
  timestamp: number;
  payload: unknown;
}

export interface SessionDetailPayload {
  session: SandboxSession;
  policy: PolicyManifest;
  files: FileEntry[];
  checkpoints: CheckpointInfo[];
  changedFiles: string[];
  diffText: string;
  logs: string;
  customerName?: string;
  approvalStatus?: ApprovalStatus;
  changedFilesCount?: number;
  lastActivityAt?: number;
}

export type {
  ActorRole,
  AuthActor,
  CheckpointInfo,
  ExportResult,
  FileEntry,
  PolicyManifest,
  SandboxSession,
};
