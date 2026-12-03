import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { CheckpointInfo, ExportResult } from "../sandbox/types";

const execFileAsync = promisify(execFile);

const VALID_SHA_RE = /^[0-9a-f]{7,40}$/i;
const VALID_GITHUB_REPO_RE = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;

function redactToken(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join("***");
}

async function runGit(cwd: string, args: string[], timeoutMs = 60_000): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  return stdout;
}

const DEFAULT_GIT_EXCLUDE_PATTERNS = [
  "node_modules/",
  ".next/",
  "dist/",
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "*secret*",
];

export async function initSessionRepo(
  workspacePath: string,
  branchName: string,
  extraExcludeGlobs: string[] = [],
): Promise<CheckpointInfo> {
  await runGit(workspacePath, ["init"]);

  // Write repo-local .git/info/exclude so secrets & build artifacts are NEVER staged or exported
  const excludePath = path.join(workspacePath, ".git", "info", "exclude");
  const excludePatterns = Array.from(
    new Set([
      ...DEFAULT_GIT_EXCLUDE_PATTERNS,
      ...extraExcludeGlobs
        .filter((g) => !g.startsWith(".git"))
        .map((g) => g.replace(/^\*\*\//, "")),
    ]),
  );
  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  fs.writeFileSync(excludePath, `${excludePatterns.join("\n")}\n`, "utf8");

  await runGit(workspacePath, ["config", "user.name", "Prompt2App Enterprise Agent"]);
  await runGit(workspacePath, ["config", "user.email", "agent@prompt2app.local"]);
  await runGit(workspacePath, ["config", "core.autocrlf", "false"]);
  await runGit(workspacePath, ["add", "-A"]);
  await runGit(workspacePath, ["commit", "--allow-empty", "-m", "chore: base snapshot"]);
  await runGit(workspacePath, ["checkout", "-b", branchName]);

  const sha = (await runGit(workspacePath, ["rev-parse", "HEAD"])).trim();
  return {
    sha,
    message: "chore: base snapshot",
    createdAt: Date.now(),
    changedFiles: [],
  };
}

export async function getBaseCommitSha(workspacePath: string): Promise<string> {
  const raw = (await runGit(workspacePath, ["rev-list", "--max-parents=0", "HEAD"])).trim();
  return raw.split(/\r?\n/)[0] ?? "";
}

export async function createCheckpoint(
  workspacePath: string,
  message: string,
): Promise<CheckpointInfo> {
  const cleanMessage = message.replace(/[\r\n]+/g, " ").trim() || "chore: agent customization";
  await runGit(workspacePath, ["add", "-A"]);

  let hasStagedChanges = false;
  try {
    await runGit(workspacePath, ["diff", "--cached", "--quiet"]);
  } catch {
    hasStagedChanges = true;
  }

  if (hasStagedChanges) {
    await runGit(workspacePath, ["commit", "-m", cleanMessage]);
  }

  const checkpoints = await listCheckpoints(workspacePath);
  if (checkpoints.length > 0) {
    return checkpoints[0];
  }

  const sha = (await runGit(workspacePath, ["rev-parse", "HEAD"])).trim();
  return {
    sha,
    message: cleanMessage,
    createdAt: Date.now(),
    changedFiles: [],
  };
}

export async function listCheckpoints(workspacePath: string): Promise<CheckpointInfo[]> {
  const delimiter = "---P2A-COMMIT---";
  const raw = await runGit(workspacePath, [
    "log",
    `--format=${delimiter}%n%H%n%s%n%ct`,
    "--name-only",
  ]);

  const entries: CheckpointInfo[] = [];
  const blocks = raw.split(delimiter).map((b) => b.trim()).filter(Boolean);

  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const sha = (lines[0] ?? "").trim();
    const message = (lines[1] ?? "").trim();
    const epochSeconds = Number((lines[2] ?? "0").trim());
    const files = lines
      .slice(3)
      .map((f) => f.trim().replace(/\\/g, "/"))
      .filter(Boolean);

    if (sha) {
      entries.push({
        sha,
        message,
        createdAt: Number.isFinite(epochSeconds) ? epochSeconds * 1000 : Date.now(),
        changedFiles: files,
      });
    }
  }

  return entries;
}

export async function getChangedFiles(workspacePath: string): Promise<string[]> {
  const baseSha = await getBaseCommitSha(workspacePath);
  if (!baseSha) return [];

  const committedRaw = await runGit(workspacePath, ["diff", "--name-only", `${baseSha}..HEAD`]);
  const workingRaw = await runGit(workspacePath, ["status", "--porcelain"]);

  const fileSet = new Set<string>();
  for (const line of committedRaw.split(/\r?\n/)) {
    const trimmed = line.trim().replace(/\\/g, "/");
    if (trimmed) fileSet.add(trimmed);
  }
  for (const line of workingRaw.split(/\r?\n/)) {
    if (line.length > 3) {
      const candidate = line.slice(3).trim().replace(/\\/g, "/");
      if (candidate) fileSet.add(candidate);
    }
  }

  return Array.from(fileSet).sort();
}

export async function getDiffFromBase(workspacePath: string): Promise<string> {
  const baseSha = await getBaseCommitSha(workspacePath);
  if (!baseSha) return "";
  return runGit(workspacePath, ["diff", baseSha]);
}

export async function rollbackToCheckpoint(workspacePath: string, sha: string): Promise<void> {
  const cleanSha = sha.trim();
  if (!VALID_SHA_RE.test(cleanSha)) {
    throw new Error(`Invalid Git checkpoint SHA: "${sha}"`);
  }

  // Verify commit exists inside this repository
  await runGit(workspacePath, ["cat-file", "-e", `${cleanSha}^{commit}`]);
  await runGit(workspacePath, ["reset", "--hard", cleanSha]);
  await runGit(workspacePath, ["clean", "-fd"]);
}

export async function exportSessionChanges(options: {
  workspacePath: string;
  exportDir: string;
  branchName: string;
  baseBranch: string;
  summary: string;
  createPr?: boolean;
  auditSummaryMarkdown?: string;
}): Promise<ExportResult> {
  const {
    workspacePath,
    exportDir,
    branchName,
    baseBranch,
    summary,
    createPr,
    auditSummaryMarkdown,
  } = options;

  // Commit any uncommitted edits so export is reproducible
  await createCheckpoint(
    workspacePath,
    `feat(custom): finalize approved changes (${branchName})`,
  );

  const baseSha = await getBaseCommitSha(workspacePath);
  const commitSha = (await runGit(workspacePath, ["rev-parse", "HEAD"])).trim();
  const changedFiles = await getChangedFiles(workspacePath);
  const diffText = baseSha ? await runGit(workspacePath, ["diff", `${baseSha}..HEAD`]) : "";

  fs.mkdirSync(exportDir, { recursive: true });
  const safeBranchFilename = branchName.replace(/[^a-zA-Z0-9._-]+/g, "-");
  const patchFilePath = path.join(exportDir, `${safeBranchFilename}.patch`);
  const summaryFilePath = path.join(exportDir, "CHANGE_SUMMARY.md");

  fs.writeFileSync(patchFilePath, diffText, "utf8");

  const summaryMarkdown = [
    `# Enterprise Customization Handover`,
    ``,
    `- **Branch:** \`${branchName}\``,
    `- **Base Branch:** \`${baseBranch}\``,
    `- **Commit SHA:** \`${commitSha}\``,
    `- **Changed Files (${changedFiles.length}):**`,
    ...changedFiles.map((f) => `  - \`${f}\``),
    ``,
    `## Customer Approval Summary`,
    ``,
    summary.trim() || "Khách hàng đã xác nhận duyệt chốt bản tùy biến.",
    ``,
    `## Patch Artifact`,
    ``,
    `\`${patchFilePath}\``,
    ``,
    ...(auditSummaryMarkdown ? [auditSummaryMarkdown] : []),
  ].join("\n");

  fs.writeFileSync(summaryFilePath, summaryMarkdown, "utf8");

  let pullRequestUrl: string | undefined;
  let prWarning: string | undefined;

  if (createPr) {
    const githubToken = process.env.GITHUB_TOKEN?.trim();
    const githubRepo = process.env.GITHUB_REPO?.trim();

    if (!githubToken || !githubRepo) {
      prWarning =
        "Chưa cấu hình GITHUB_TOKEN / GITHUB_REPO nên đã xuất nhánh Git nội bộ và file .patch thay cho Pull Request.";
    } else if (!VALID_GITHUB_REPO_RE.test(githubRepo)) {
      prWarning =
        `Định dạng GITHUB_REPO không hợp lệ ("${githubRepo}", cần dạng "owner/repo"). File .patch đã được xuất đầy đủ.`;
    } else if (!diffText.trim()) {
      prWarning = "Chưa có thay đổi mã nguồn so với bản gốc nên không tạo Pull Request.";
    } else {
      let tempPrDir: string | null = null;
      try {
        // Push branch cleanly onto remote by applying the verified .patch on top of baseBranch
        // (avoids unrelated-history errors since sandbox repos initialize from a fresh snapshot).
        const remoteUrl = `https://x-access-token:${encodeURIComponent(githubToken)}@github.com/${githubRepo}.git`;
        tempPrDir = fs.mkdtempSync(path.join(os.tmpdir(), "p2a-pr-push-"));
        await runGit(tempPrDir, [
          "clone",
          "--depth",
          "1",
          "--branch",
          baseBranch,
          remoteUrl,
          "repo",
        ]);
        const prRepoDir = path.join(tempPrDir, "repo");
        await runGit(prRepoDir, ["config", "user.name", "Prompt2App Enterprise Agent"]);
        await runGit(prRepoDir, ["config", "user.email", "agent@prompt2app.local"]);
        await runGit(prRepoDir, ["checkout", "-b", branchName]);
        await runGit(prRepoDir, ["apply", "--whitespace=nowarn", patchFilePath]);
        await runGit(prRepoDir, ["add", "-A"]);
        await runGit(prRepoDir, [
          "commit",
          "-m",
          `feat(custom): ${summary.replace(/[\r\n]+/g, " ").trim().slice(0, 72) || branchName}`,
        ]);
        await runGit(prRepoDir, ["push", "--force-with-lease", "origin", branchName]);

        const prRes = await fetch(`https://api.github.com/repos/${githubRepo}/pulls`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${githubToken}`,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
            "X-GitHub-Api-Version": "2022-11-28",
          },
          body: JSON.stringify({
            title: `[Prompt2App] Customer customization (${branchName})`,
            head: branchName,
            base: baseBranch,
            body: summaryMarkdown,
          }),
        });

        if (prRes.ok) {
          const data = (await prRes.json()) as { html_url?: string };
          pullRequestUrl = data.html_url;
        } else {
          const errText = redactToken(await prRes.text(), githubToken);
          prWarning = `Tạo GitHub PR thất bại (HTTP ${prRes.status}): ${errText.slice(0, 240)}. File .patch đã được xuất đầy đủ.`;
        }
      } catch (err) {
        const rawErr = err instanceof Error ? err.message : "unknown";
        prWarning = `Không thể đẩy nhánh / tạo GitHub PR (${redactToken(rawErr, githubToken).slice(0, 240)}). File .patch đã được xuất đầy đủ.`;
      } finally {
        if (tempPrDir) {
          try {
            fs.rmSync(tempPrDir, { recursive: true, force: true });
          } catch {
            // Best-effort cleanup
          }
        }
      }
    }
  }

  return {
    branchName,
    commitSha,
    changedFiles,
    diffText,
    patchFilePath,
    summaryFilePath,
    pullRequestUrl,
    prWarning,
  };
}
