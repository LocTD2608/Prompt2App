import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { appendAuditEvent } from "../audit/audit-logger";
import { PolicyGuard } from "../policy/policy-guard";
import type { PolicyManifest } from "../policy/schema";
import type { ApprovalStatus, CustomizationPlan } from "../types";
import type { PortAllocator } from "./port-allocator";
import type { SandboxProvider, SandboxSession } from "./types";

const execFileAsync = promisify(execFile);

export interface SessionRecord {
  session: SandboxSession;
  policy: PolicyManifest;
  policyGuard: PolicyGuard;
  baseRepoPath: string;
  provider: SandboxProvider;
  customerName?: string;
  inviteTokenHash?: string;
  lastActivityAt: number;
  approvalStatus: ApprovalStatus;
  pendingPlan?: CustomizationPlan | null;
  pendingPrompt?: string | null;
}

export type SessionRecordInput = Omit<
  SessionRecord,
  "lastActivityAt" | "approvalStatus"
> &
  Partial<Pick<SessionRecord, "lastActivityAt" | "approvalStatus">>;

interface PersistedSessionEntry {
  session: SandboxSession;
  baseRepoPath: string;
  projectId: string;
  policy?: PolicyManifest;
  customerName?: string;
  inviteTokenHash?: string;
  lastActivityAt?: number;
  approvalStatus?: ApprovalStatus;
}

export interface ManagedDockerContainerInfo {
  id: string;
  name: string;
  state: string;
  sessionId: string;
}

interface SessionStoreGlobal {
  records: Map<string, SessionRecord>;
  initPromise?: Promise<void>;
  reaperTimer?: ReturnType<typeof setInterval>;
}

const globalForStore = globalThis as typeof globalThis & {
  __p2aEnterpriseSessionStore?: SessionStoreGlobal;
};

function getGlobalStore(): SessionStoreGlobal {
  if (!globalForStore.__p2aEnterpriseSessionStore) {
    globalForStore.__p2aEnterpriseSessionStore = {
      records: new Map<string, SessionRecord>(),
    };
  }
  return globalForStore.__p2aEnterpriseSessionStore;
}

export function getSandboxRoot(): string {
  const configured = process.env.SANDBOX_ROOT?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  return path.resolve(process.cwd(), ".sandboxes");
}

function getMetadataFilePath(): string {
  return path.join(getSandboxRoot(), "sessions.json");
}

function persistMetadataIndex(): void {
  try {
    const root = getSandboxRoot();
    fs.mkdirSync(root, { recursive: true });
    const summary: PersistedSessionEntry[] = Array.from(
      getGlobalStore().records.values(),
    ).map((rec) => ({
      session: rec.session,
      baseRepoPath: rec.baseRepoPath,
      projectId: rec.policy.projectId,
      policy: rec.policy,
      ...(rec.customerName ? { customerName: rec.customerName } : {}),
      ...(rec.inviteTokenHash ? { inviteTokenHash: rec.inviteTokenHash } : {}),
      lastActivityAt: rec.lastActivityAt,
      approvalStatus: rec.approvalStatus,
    }));

    const targetPath = getMetadataFilePath();
    const tmpPath = `${targetPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(summary, null, 2), "utf8");
    fs.renameSync(tmpPath, targetPath);
  } catch {
    // Best-effort metadata persistence
  }
}

export async function listManagedDockerContainersDefault(): Promise<
  ManagedDockerContainerInfo[]
> {
  try {
    const { stdout } = await execFileAsync(
      "docker",
      [
        "ps",
        "-a",
        "--filter",
        "label=managed-by=prompt2app-studio",
        "--format",
        '{{.ID}}|{{.Names}}|{{.State}}|{{.Label "p2a-session"}}',
      ],
      { timeout: 8000, windowsHide: true },
    );
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [id = "", name = "", state = "", sessionId = ""] = line.split("|");
        return { id, name, state: state.toLowerCase(), sessionId };
      });
  } catch {
    return [];
  }
}

export async function removeDockerContainerDefault(idOrName: string): Promise<void> {
  try {
    await execFileAsync("docker", ["rm", "-f", "-v", idOrName], {
      timeout: 15_000,
      windowsHide: true,
    });
  } catch {
    // Best-effort orphan cleanup
  }
}

export const sessionStore = {
  set(record: SessionRecordInput): SessionRecord {
    const existing = getGlobalStore().records.get(record.session.sessionId);
    const full: SessionRecord = {
      ...record,
      customerName: record.customerName ?? existing?.customerName,
      inviteTokenHash: record.inviteTokenHash ?? existing?.inviteTokenHash,
      lastActivityAt: record.lastActivityAt ?? Date.now(),
      approvalStatus: record.approvalStatus ?? existing?.approvalStatus ?? "editing",
      pendingPlan:
        record.pendingPlan !== undefined ? record.pendingPlan : existing?.pendingPlan,
      pendingPrompt:
        record.pendingPrompt !== undefined
          ? record.pendingPrompt
          : existing?.pendingPrompt,
    };
    getGlobalStore().records.set(full.session.sessionId, full);
    persistMetadataIndex();
    return full;
  },

  get(sessionId: string): SessionRecord | null {
    return getGlobalStore().records.get(sessionId) ?? null;
  },

  update(
    sessionId: string,
    patch: Partial<
      Pick<
        SessionRecord,
        | "customerName"
        | "inviteTokenHash"
        | "lastActivityAt"
        | "approvalStatus"
        | "pendingPlan"
        | "pendingPrompt"
      >
    >,
  ): SessionRecord | null {
    const existing = getGlobalStore().records.get(sessionId);
    if (!existing) return null;
    const updated: SessionRecord = {
      ...existing,
      ...patch,
    };
    getGlobalStore().records.set(sessionId, updated);
    persistMetadataIndex();
    return updated;
  },

  touch(sessionId: string, nowMs = Date.now()): void {
    const existing = getGlobalStore().records.get(sessionId);
    if (!existing) return;
    existing.lastActivityAt = nowMs;
    persistMetadataIndex();
  },

  findByInviteTokenHash(tokenHash: string): SessionRecord | null {
    if (!tokenHash) return null;
    for (const rec of getGlobalStore().records.values()) {
      if (rec.inviteTokenHash === tokenHash) {
        return rec;
      }
    }
    return null;
  },

  list(): SessionRecord[] {
    return Array.from(getGlobalStore().records.values()).sort(
      (a, b) => b.session.createdAt - a.session.createdAt,
    );
  },

  count(): number {
    return getGlobalStore().records.size;
  },

  delete(sessionId: string): boolean {
    const deleted = getGlobalStore().records.delete(sessionId);
    persistMetadataIndex();
    return deleted;
  },

  clear(): void {
    getGlobalStore().records.clear();
  },
};

export async function rehydrateFromDisk(options: {
  provider: SandboxProvider;
  portAllocator: PortAllocator;
  listContainers?: () => Promise<ManagedDockerContainerInfo[]>;
  removeContainer?: (idOrName: string) => Promise<void>;
}): Promise<{ restored: number; cleanedOrphans: number }> {
  const metaPath = getMetadataFilePath();
  const listContainers =
    options.listContainers ?? listManagedDockerContainersDefault;
  const removeContainer =
    options.removeContainer ?? removeDockerContainerDefault;

  const containers = await listContainers();
  const runningBySessionId = new Map<string, ManagedDockerContainerInfo>();
  const runningByContainerId = new Map<string, ManagedDockerContainerInfo>();
  for (const c of containers) {
    if (c.state === "running") {
      if (c.sessionId) runningBySessionId.set(c.sessionId, c);
      if (c.id) runningByContainerId.set(c.id, c);
    }
  }

  let restored = 0;
  const keptContainerIds = new Set<string>();

  if (fs.existsSync(metaPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(metaPath, "utf8")) as PersistedSessionEntry[];
      if (Array.isArray(raw)) {
        for (const entry of raw) {
          if (!entry?.session?.sessionId || !entry.policy) continue;
          const sid = entry.session.sessionId;
          const liveContainer =
            runningBySessionId.get(sid) ??
            runningByContainerId.get(entry.session.containerId);

          const workspaceExists =
            entry.session.workspacePath && fs.existsSync(entry.session.workspacePath);

          if (!liveContainer || !workspaceExists) {
            continue;
          }

          const policyGuard = new PolicyGuard(entry.session.workspacePath, entry.policy);
          sessionStore.set({
            session: {
              ...entry.session,
              containerId: liveContainer.id || entry.session.containerId,
              status: "running",
            },
            policy: entry.policy,
            policyGuard,
            baseRepoPath: entry.baseRepoPath,
            provider: options.provider,
            customerName: entry.customerName,
            inviteTokenHash: entry.inviteTokenHash,
            lastActivityAt: entry.lastActivityAt ?? entry.session.createdAt,
            approvalStatus: entry.approvalStatus ?? "editing",
          });
          options.portAllocator.reserve(entry.session.previewPort);
          if (liveContainer.id) keptContainerIds.add(liveContainer.id);
          restored += 1;
        }
      }
    } catch {
      // Corrupt sessions.json should not block boot
    }
  }

  // Clean up any managed containers that are stopped or no longer tracked
  let cleanedOrphans = 0;
  for (const c of containers) {
    if (!keptContainerIds.has(c.id)) {
      await removeContainer(c.id || c.name);
      cleanedOrphans += 1;
    }
  }

  persistMetadataIndex();
  return { restored, cleanedOrphans };
}

export async function reapIdleSessions(
  ttlMinutes: number,
  nowMs = Date.now(),
): Promise<string[]> {
  if (!Number.isFinite(ttlMinutes) || ttlMinutes <= 0) return [];
  const ttlMs = ttlMinutes * 60_000;
  const expired = sessionStore
    .list()
    .filter((rec) => nowMs - rec.lastActivityAt > ttlMs);

  const reapedIds: string[] = [];
  for (const rec of expired) {
    const sid = rec.session.sessionId;
    appendAuditEvent({
      sessionId: sid,
      actorRole: "system",
      actorId: "idle-reaper",
      action: "SESSION_REAPED_IDLE",
      summary: `Thu hồi phiên nhàn rỗi quá ${ttlMinutes} phút.`,
      workspacePath: rec.session.workspacePath,
    });
    try {
      await rec.provider.destroySession(sid);
      reapedIds.push(sid);
    } catch {
      // Ignore individual reaper error
    }
  }
  return reapedIds;
}

export function getMaxConcurrentSessions(): number {
  const parsed = Number(process.env.MAX_CONCURRENT_SESSIONS || 3);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 3;
}

export function getIdleTtlMinutes(): number {
  const parsed = Number(process.env.SESSION_IDLE_TTL_MINUTES || 120);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 120;
}

export async function ensureRuntimeInitialized(): Promise<void> {
  if (process.env.VITEST) return;
  const store = getGlobalStore();
  if (store.initPromise) {
    return store.initPromise;
  }

  store.initPromise = (async () => {
    const { getDefaultSandboxProvider } = await import("./docker-provider");
    const provider = getDefaultSandboxProvider();
    await rehydrateFromDisk({
      provider,
      portAllocator: provider.getPortAllocator(),
    });

    if (!store.reaperTimer) {
      const ttl = getIdleTtlMinutes();
      store.reaperTimer = setInterval(() => {
        void reapIdleSessions(ttl);
      }, 5 * 60_000);
      store.reaperTimer.unref?.();
    }
  })();

  return store.initPromise;
}
