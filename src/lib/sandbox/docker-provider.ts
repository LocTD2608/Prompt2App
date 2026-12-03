import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  createCheckpoint as gitCreateCheckpoint,
  exportSessionChanges,
  getChangedFiles as gitGetChangedFiles,
  getDiffFromBase,
  initSessionRepo,
  listCheckpoints as gitListCheckpoints,
  rollbackToCheckpoint,
} from "../git/git-ops";
import { summarizeAuditLogMarkdown } from "../audit/audit-logger";
import { PolicyGuard } from "../policy/policy-guard";
import type { PolicyManifest } from "../policy/schema";
import { PortAllocator } from "./port-allocator";
import { getSandboxRoot, sessionStore } from "./session-store";
import type {
  CheckpointInfo,
  CodeSearchMatch,
  ExecResult,
  ExportResult,
  FileEntry,
  SandboxCreateOptions,
  SandboxProvider,
  SandboxSession,
} from "./types";
import {
  cloneBaseRepoSafely,
  listWorkspaceFiles,
  patchWorkspaceFile,
  readWorkspaceFile,
  searchWorkspaceCode,
} from "./workspace-fs";

const execFileAsync = promisify(execFile);

export interface DockerAvailability {
  available: boolean;
  version?: string;
  osType?: string;
  error?: string;
}

export function sanitizeDockerToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || "default";
}

export function toDockerHostMountPath(hostPath: string): string {
  const resolved = path.resolve(hostPath);

  // Support Docker-out-of-Docker (Studio running inside a container talking to host docker.sock):
  // translate workspacePath under SANDBOX_ROOT to the corresponding host path SANDBOX_HOST_ROOT.
  const sandboxHostRoot = process.env.SANDBOX_HOST_ROOT?.trim();
  if (sandboxHostRoot) {
    const sandboxRoot = getSandboxRoot();
    const rel = path.relative(sandboxRoot, resolved);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      const normalizedHostRoot = sandboxHostRoot.replace(/[\\/]+$/, "");
      const posixRel = rel.replace(/\\/g, "/");
      return `${normalizedHostRoot.replace(/\\/g, "/")}/${posixRel}`;
    }
  }

  if (process.platform === "win32") {
    return resolved.replace(/\\/g, "/");
  }
  return resolved;
}

export function resolvePreviewUrl(previewPort: number, sessionId?: string): string {
  const template = process.env.PREVIEW_PUBLIC_URL_TEMPLATE?.trim();
  if (template) {
    return template
      .replace(/\{port\}/g, String(previewPort))
      .replace(/\{sessionId\}/g, encodeURIComponent(sessionId ?? ""));
  }
  return `http://127.0.0.1:${previewPort}`;
}

export function buildDockerRunArgs(params: {
  containerName: string;
  sessionId?: string;
  previewPort: number;
  workspacePath: string;
  imageTag: string;
  policy: PolicyManifest;
  usePrebuiltNodeModulesVolume: boolean;
  envVars?: Record<string, string>;
}): string[] {
  const {
    containerName,
    sessionId,
    previewPort,
    workspacePath,
    imageTag,
    policy,
    usePrebuiltNodeModulesVolume,
    envVars,
  } = params;

  const bindHost = process.env.PREVIEW_BIND_HOST?.trim() || "127.0.0.1";
  const memoryLimit = process.env.SANDBOX_MEMORY_LIMIT?.trim() || "1536m";
  const cpuLimit = process.env.SANDBOX_CPU_LIMIT?.trim() || "1.5";
  const pidsLimit = process.env.SANDBOX_PIDS_LIMIT?.trim() || "256";

  const args: string[] = [
    "run",
    "-d",
    "--name",
    containerName,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--label",
    "managed-by=prompt2app-studio",
    "--label",
    `p2a-session=${sessionId ?? containerName}`,
    "-p",
    `${bindHost}:${previewPort}:${policy.runtime.containerPort}`,
    "-v",
    `${toDockerHostMountPath(workspacePath)}:/workspace`,
    "-w",
    "/workspace",
    `--memory=${memoryLimit}`,
    `--cpus=${cpuLimit}`,
    `--pids-limit=${pidsLimit}`,
  ];

  if (usePrebuiltNodeModulesVolume) {
    args.push("-v", "/workspace/node_modules");
  }

  const network = process.env.DOCKER_NETWORK?.trim() || policy.runtime.dockerNetwork?.trim();
  if (network) {
    args.push("--network", network);
  }

  // Only pass explicitly allowlisted env vars from policy manifest
  const allowlist = new Set(policy.runtime.envPassthroughAllowlist);
  const mergedEnv: Record<string, string | undefined> = {
    ...process.env,
    ...(envVars ?? {}),
  };

  for (const key of allowlist) {
    const val = mergedEnv[key];
    if (typeof val === "string" && val.length > 0) {
      args.push("-e", `${key}=${val}`);
    }
  }

  args.push(imageTag);

  // Boot command: install dependencies only if missing, then launch dev server.
  // Do NOT prefix devCommand with `exec` directly, because compound commands like
  // `pnpm codegen && pnpm dev` would replace the shell on the first command and skip `pnpm dev`.
  const bootScript = [
    `if [ ! -d /workspace/node_modules ] || [ -z "$(ls -A /workspace/node_modules 2>/dev/null)" ]; then ${policy.runtime.installCommand}; fi`,
    policy.runtime.devCommand,
  ].join(" && ");

  args.push("sh", "-lc", bootScript);
  return args;
}

export async function checkDockerAvailability(): Promise<DockerAvailability> {
  try {
    const { stdout } = await execFileAsync(
      "docker",
      ["info", "--format", "{{.ServerVersion}}|{{.OSType}}"],
      { timeout: 5000, windowsHide: true },
    );
    const [version, osType] = stdout.trim().split("|");
    return {
      available: true,
      version: version || "unknown",
      osType: osType || "linux",
    };
  } catch (err) {
    const rawMsg =
      err instanceof Error ? err.message : "Docker daemon is not reachable.";
    return {
      available: false,
      error: `Docker Engine chưa sẵn sàng (${rawMsg.split("\n")[0]}). Hãy mở Docker Desktop (Windows) hoặc kiểm tra dockerd (Linux).`,
    };
  }
}

async function runDocker(args: string[], timeoutMs = 120_000): Promise<ExecResult> {
  const started = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync("docker", args, {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    });
    return {
      exitCode: 0,
      stdout,
      stderr,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    const errorObj = err as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    return {
      exitCode: typeof errorObj.code === "number" ? errorObj.code : 1,
      stdout: errorObj.stdout ?? "",
      stderr: errorObj.stderr || errorObj.message || "Docker command failed",
      durationMs: Date.now() - started,
    };
  }
}

async function waitForHealthcheck(
  url: string,
  containerId: string,
  timeoutMs = 45_000,
): Promise<{ healthy: boolean; lastError?: string }> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "Timed out waiting for container HTTP server.";

  while (Date.now() < deadline) {
    // Fail fast if container crashed/exited instead of blocking for the full timeout
    const stateCheck = await runDocker(
      ["inspect", "-f", "{{.State.Running}}|{{.State.ExitCode}}", containerId],
      3000,
    );
    if (stateCheck.exitCode === 0) {
      const [running, exitCode] = stateCheck.stdout.trim().split("|");
      if (running === "false") {
        return {
          healthy: false,
          lastError: `Container exited prematurely (exit code ${exitCode || "unknown"}).`,
        };
      }
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
      clearTimeout(timer);
      if ((res.status >= 200 && res.status < 400) || res.status === 401 || res.status === 403) {
        return { healthy: true };
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Connection refused";
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
  }

  return { healthy: false, lastError };
}

function computeBaseImageHash(baseRepoPath: string, dockerfileAbs: string): string {
  const hash = crypto.createHash("sha256");
  const candidateFiles = [
    dockerfileAbs,
    path.join(baseRepoPath, "package.json"),
    path.join(baseRepoPath, "pnpm-lock.yaml"),
    path.join(baseRepoPath, "package-lock.json"),
    path.join(baseRepoPath, "yarn.lock"),
  ];
  for (const file of candidateFiles) {
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      hash.update(path.basename(file));
      hash.update(fs.readFileSync(file));
    }
  }
  return hash.digest("hex").slice(0, 12);
}

export class DockerSandboxProvider implements SandboxProvider {
  private readonly portAllocator: PortAllocator;

  constructor(portAllocator?: PortAllocator) {
    this.portAllocator = portAllocator ?? new PortAllocator();
  }

  getPortAllocator(): PortAllocator {
    return this.portAllocator;
  }

  private getSessionRecordOrThrow(sessionId: string) {
    const record = sessionStore.get(sessionId);
    if (!record) {
      throw new Error(`SESSION_NOT_FOUND: Không tìm thấy phiên sandbox "${sessionId}".`);
    }
    return record;
  }

  private async ensureBaseImage(
    baseRepoPath: string,
    policy: PolicyManifest,
  ): Promise<{ imageTag: string; hasPrebuiltDockerfile: boolean }> {
    const dockerfileRel = policy.runtime.dockerfilePath || "Dockerfile";
    const dockerfileAbs = path.resolve(baseRepoPath, dockerfileRel);

    if (!fs.existsSync(dockerfileAbs)) {
      return {
        imageTag: policy.runtime.baseImage,
        hasPrebuiltDockerfile: false,
      };
    }

    const contentHash = computeBaseImageHash(baseRepoPath, dockerfileAbs);
    const imageTag = `p2a-base-${sanitizeDockerToken(policy.projectId)}:${contentHash}`;
    const forceRebuild = process.env.REBUILD_BASE_IMAGES === "true";

    if (!forceRebuild) {
      const inspect = await runDocker(["image", "inspect", imageTag], 10_000);
      if (inspect.exitCode === 0) {
        return { imageTag, hasPrebuiltDockerfile: true };
      }
    }

    const buildRes = await runDocker(
      ["build", "-t", imageTag, "-f", dockerfileAbs, baseRepoPath],
      300_000,
    );
    if (buildRes.exitCode !== 0) {
      throw new Error(
        `Docker build thất bại cho ${imageTag}:\n${buildRes.stderr || buildRes.stdout}`,
      );
    }

    return { imageTag, hasPrebuiltDockerfile: true };
  }

  async createSession(options: SandboxCreateOptions): Promise<SandboxSession> {
    const dockerStatus = await checkDockerAvailability();
    if (!dockerStatus.available) {
      throw new Error(dockerStatus.error || "Docker daemon is not running.");
    }

    const { sessionId, baseRepoPath, policy, envVars } = options;
    const safeSessionSlug = sanitizeDockerToken(sessionId);
    const sandboxRoot = getSandboxRoot();
    const sessionDir = path.join(sandboxRoot, safeSessionSlug);
    const workspacePath = path.join(sessionDir, "repo");
    const branchName = `${policy.git.branchPrefix}${safeSessionSlug}`;
    const containerName = `p2a-${safeSessionSlug}`;

    const previewPort = await this.portAllocator.allocate();
    let containerId = "";

    try {
      // Step 1: Clone base repo safely (never mutates original baseRepoPath)
      cloneBaseRepoSafely(baseRepoPath, workspacePath);

      // Step 2: Initialize clean isolated Git repo & customer branch (excluding hidden secrets)
      await initSessionRepo(
        workspacePath,
        branchName,
        policy.permissions.hiddenFromReadGlobs,
      );

      // Step 3: Build/reuse Docker image
      const { imageTag, hasPrebuiltDockerfile } = await this.ensureBaseImage(
        baseRepoPath,
        policy,
      );

      // Remove stale container and anonymous volumes with same name if any
      await runDocker(["rm", "-f", "-v", containerName], 10_000);

      // Step 4: Start isolated container with security & resource limits
      const runArgs = buildDockerRunArgs({
        containerName,
        sessionId,
        previewPort,
        workspacePath,
        imageTag,
        policy,
        usePrebuiltNodeModulesVolume: hasPrebuiltDockerfile,
        envVars,
      });

      const runRes = await runDocker(runArgs, 30_000);
      if (runRes.exitCode !== 0) {
        throw new Error(
          `Không thể khởi chạy Docker container (${containerName}): ${runRes.stderr || runRes.stdout}`,
        );
      }

      containerId = runRes.stdout.trim();
      const healthPath = policy.runtime.healthcheckPath.startsWith("/")
        ? policy.runtime.healthcheckPath
        : `/${policy.runtime.healthcheckPath}`;
      const previewUrl = resolvePreviewUrl(previewPort, sessionId);
      const healthHost = process.env.SANDBOX_HEALTHCHECK_HOST?.trim() || "127.0.0.1";
      const healthUrl = `http://${healthHost}:${previewPort}${healthPath}`;
      const healthTimeoutMs = hasPrebuiltDockerfile ? 45_000 : 120_000;

      const health = await waitForHealthcheck(healthUrl, containerId, healthTimeoutMs);
      if (!health.healthy) {
        const logs = await runDocker(["logs", "--tail", "40", containerId], 5000);
        throw new Error(
          `Container ${containerName} không phản hồi tại ${healthUrl} (${health.lastError}).\nLogs:\n${logs.stdout}\n${logs.stderr}`,
        );
      }

      const session: SandboxSession = {
        sessionId,
        projectId: policy.projectId,
        workspacePath,
        containerId,
        containerName,
        previewPort,
        previewUrl,
        branchName,
        status: "running",
        createdAt: Date.now(),
      };

      const policyGuard = new PolicyGuard(workspacePath, policy);
      sessionStore.set({
        session,
        policy,
        policyGuard,
        baseRepoPath,
        provider: this,
      });

      return session;
    } catch (err) {
      if (containerId) {
        await runDocker(["rm", "-f", "-v", containerId], 10_000);
      }
      this.portAllocator.release(previewPort);
      try {
        fs.rmSync(sessionDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  async getSession(sessionId: string): Promise<SandboxSession | null> {
    return sessionStore.get(sessionId)?.session ?? null;
  }

  async destroySession(sessionId: string): Promise<void> {
    const record = sessionStore.get(sessionId);
    if (!record) return;

    if (record.session.containerId) {
      await runDocker(["rm", "-f", "-v", record.session.containerId], 15_000);
    }

    this.portAllocator.release(record.session.previewPort);
    sessionStore.delete(sessionId);

    const sessionDir = path.dirname(record.session.workspacePath);
    try {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }

  async listFiles(sessionId: string, dir = "."): Promise<FileEntry[]> {
    const record = this.getSessionRecordOrThrow(sessionId);
    return listWorkspaceFiles(record.session.workspacePath, record.policyGuard, dir);
  }

  async searchCode(
    sessionId: string,
    query: string,
    maxResults = 25,
  ): Promise<CodeSearchMatch[]> {
    const record = this.getSessionRecordOrThrow(sessionId);
    return searchWorkspaceCode(record.session.workspacePath, record.policyGuard, query, maxResults);
  }

  async readFile(sessionId: string, relPath: string, startLine?: number, endLine?: number) {
    const record = this.getSessionRecordOrThrow(sessionId);
    return readWorkspaceFile(record.policyGuard, relPath, startLine, endLine);
  }

  async patchFile(
    sessionId: string,
    relPath: string,
    searchBlock: string,
    replaceBlock: string,
  ): Promise<{ bytesWritten: number }> {
    const record = this.getSessionRecordOrThrow(sessionId);
    const result = patchWorkspaceFile(record.policyGuard, relPath, searchBlock, replaceBlock);
    return { bytesWritten: result.bytesWritten };
  }

  async exec(sessionId: string, command: string, timeoutMs = 120_000): Promise<ExecResult> {
    const record = this.getSessionRecordOrThrow(sessionId);
    return runDocker(
      ["exec", "-w", "/workspace", record.session.containerId, "sh", "-lc", command],
      timeoutMs,
    );
  }

  async runBuildCheck(sessionId: string): Promise<ExecResult> {
    const record = this.getSessionRecordOrThrow(sessionId);
    // Strictly execute ONLY the fixed buildCheckCommand from Policy Manifest
    return this.exec(sessionId, record.policy.runtime.buildCheckCommand, 120_000);
  }

  async getLogs(sessionId: string, tailLines = 80): Promise<string> {
    const record = this.getSessionRecordOrThrow(sessionId);
    const safeTail = Math.max(1, Math.min(500, Math.floor(tailLines)));
    const res = await runDocker(
      ["logs", "--tail", String(safeTail), record.session.containerId],
      10_000,
    );
    return [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
  }

  async createCheckpoint(sessionId: string, message: string): Promise<CheckpointInfo> {
    const record = this.getSessionRecordOrThrow(sessionId);
    return gitCreateCheckpoint(record.session.workspacePath, message);
  }

  async listCheckpoints(sessionId: string): Promise<CheckpointInfo[]> {
    const record = this.getSessionRecordOrThrow(sessionId);
    return gitListCheckpoints(record.session.workspacePath);
  }

  async rollbackCheckpoint(sessionId: string, sha: string): Promise<void> {
    const record = this.getSessionRecordOrThrow(sessionId);
    await rollbackToCheckpoint(record.session.workspacePath, sha);
  }

  async getChangedFiles(sessionId: string): Promise<string[]> {
    const record = this.getSessionRecordOrThrow(sessionId);
    return gitGetChangedFiles(record.session.workspacePath);
  }

  async getDiff(sessionId: string): Promise<string> {
    const record = this.getSessionRecordOrThrow(sessionId);
    return getDiffFromBase(record.session.workspacePath);
  }

  async exportChanges(
    sessionId: string,
    summary: string,
    createPr = false,
  ): Promise<ExportResult> {
    const record = this.getSessionRecordOrThrow(sessionId);
    const sessionDir = path.dirname(record.session.workspacePath);
    const exportDir = path.join(sessionDir, "exports");
    const auditSummaryMarkdown = summarizeAuditLogMarkdown(
      sessionId,
      record.session.workspacePath,
    );

    return exportSessionChanges({
      workspacePath: record.session.workspacePath,
      exportDir,
      branchName: record.session.branchName,
      baseBranch: record.policy.git.baseBranch,
      summary,
      createPr,
      auditSummaryMarkdown,
    });
  }
}

const globalForDockerProvider = globalThis as typeof globalThis & {
  __p2aDockerSandboxProvider?: DockerSandboxProvider;
};

export function getDefaultSandboxProvider(): DockerSandboxProvider {
  if (!globalForDockerProvider.__p2aDockerSandboxProvider) {
    globalForDockerProvider.__p2aDockerSandboxProvider = new DockerSandboxProvider();
  }
  return globalForDockerProvider.__p2aDockerSandboxProvider;
}
