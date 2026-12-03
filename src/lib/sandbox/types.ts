import type { FilePermissionState, PolicyManifest } from "../policy/schema";

export interface SandboxSession {
  sessionId: string;
  projectId: string;
  workspacePath: string;
  containerId: string;
  containerName: string;
  previewPort: number;
  previewUrl: string;
  branchName: string;
  status: "starting" | "running" | "error" | "stopped";
  createdAt: number;
}

export interface SandboxCreateOptions {
  sessionId: string;
  baseRepoPath: string;
  policy: PolicyManifest;
  envVars?: Record<string, string>;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface FileEntry {
  path: string;
  type: "file" | "dir";
  permission: FilePermissionState;
}

export interface CodeSearchMatch {
  path: string;
  line: number;
  preview: string;
  permission: FilePermissionState;
}

export interface CheckpointInfo {
  sha: string;
  message: string;
  createdAt: number;
  changedFiles: string[];
}

export interface ExportResult {
  branchName: string;
  commitSha: string;
  changedFiles: string[];
  diffText: string;
  patchFilePath: string;
  summaryFilePath?: string;
  pullRequestUrl?: string;
  prWarning?: string;
}

export interface SandboxProvider {
  createSession(options: SandboxCreateOptions): Promise<SandboxSession>;
  getSession(sessionId: string): Promise<SandboxSession | null>;
  destroySession(sessionId: string): Promise<void>;

  listFiles(sessionId: string, dir?: string): Promise<FileEntry[]>;
  searchCode(sessionId: string, query: string, maxResults?: number): Promise<CodeSearchMatch[]>;
  readFile(
    sessionId: string,
    relPath: string,
    startLine?: number,
    endLine?: number,
  ): Promise<{ content: string; totalLines: number; permission: FilePermissionState }>;
  patchFile(
    sessionId: string,
    relPath: string,
    searchBlock: string,
    replaceBlock: string,
  ): Promise<{ bytesWritten: number }>;

  exec(sessionId: string, command: string, timeoutMs?: number): Promise<ExecResult>;
  runBuildCheck(sessionId: string): Promise<ExecResult>;
  getLogs(sessionId: string, tailLines?: number): Promise<string>;

  createCheckpoint(sessionId: string, message: string): Promise<CheckpointInfo>;
  listCheckpoints(sessionId: string): Promise<CheckpointInfo[]>;
  rollbackCheckpoint(sessionId: string, sha: string): Promise<void>;
  getChangedFiles(sessionId: string): Promise<string[]>;
  getDiff(sessionId: string): Promise<string>;
  exportChanges(sessionId: string, summary: string, createPr?: boolean): Promise<ExportResult>;
}
