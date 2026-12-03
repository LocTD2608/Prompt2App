import fs from "node:fs";
import path from "node:path";
import type { PolicyGuard } from "../policy/policy-guard";
import type { CodeSearchMatch, FileEntry } from "./types";

const SKIP_CLONE_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  ".sandboxes",
  ".turbo",
]);

const SKIP_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  ".sandboxes",
  ".turbo",
]);

const MAX_READ_LINES = 250;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;

export function cloneBaseRepoSafely(baseRepoPath: string, targetWorkspacePath: string): void {
  const sourceRoot = path.resolve(baseRepoPath);
  const destRoot = path.resolve(targetWorkspacePath);

  if (!fs.existsSync(sourceRoot)) {
    throw new Error(`Thư mục Base Repo không tồn tại: ${sourceRoot}`);
  }

  fs.mkdirSync(destRoot, { recursive: true });

  const copyRecursive = (srcDir: string, dstDir: string) => {
    const entries = fs.readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP_CLONE_DIRS.has(entry.name)) continue;

      const srcPath = path.join(srcDir, entry.name);
      const dstPath = path.join(dstDir, entry.name);

      // Guard against infinite recursion when SANDBOX_ROOT is placed inside baseRepoPath
      const normSrc = process.platform === "win32" ? srcPath.toLowerCase() : srcPath;
      const normDest = process.platform === "win32" ? destRoot.toLowerCase() : destRoot;
      if (normDest === normSrc || normDest.startsWith(`${normSrc}${path.sep}`)) {
        continue;
      }

      if (entry.isDirectory()) {
        fs.mkdirSync(dstPath, { recursive: true });
        copyRecursive(srcPath, dstPath);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, dstPath);
      }
      // Deliberately skip symlinks when cloning base code for sandbox safety
    }
  };

  copyRecursive(sourceRoot, destRoot);
}

export function listWorkspaceFiles(
  workspaceRoot: string,
  policyGuard: PolicyGuard,
  dir = ".",
): FileEntry[] {
  const checked = policyGuard.validateDirectoryPath(dir);
  if (!checked.ok || !checked.resolvedAbsolute) {
    throw new Error(
      checked.decision
        ? `${checked.decision.code}: ${checked.decision.reason}`
        : `Invalid directory: ${dir}`,
    );
  }

  if (!fs.existsSync(checked.resolvedAbsolute)) {
    return [];
  }

  const results: FileEntry[] = [];

  const walk = (absDir: string, relPrefix: string) => {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) {
        return a.isDirectory() ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
      if (entry.isDirectory() && SKIP_SCAN_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;

      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const isDir = entry.isDirectory();
      const permission = policyGuard.classifyPath(relPath, isDir);
      if (permission === "HIDDEN") continue;

      results.push({
        path: relPath,
        type: isDir ? "dir" : "file",
        permission,
      });

      if (isDir) {
        walk(path.join(absDir, entry.name), relPath);
      }
    }
  };

  const basePrefix = checked.normalizedPath === "." ? "" : checked.normalizedPath;
  walk(checked.resolvedAbsolute, basePrefix);
  return results;
}

export function searchWorkspaceCode(
  workspaceRoot: string,
  policyGuard: PolicyGuard,
  query: string,
  maxResults = 25,
): CodeSearchMatch[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const needle = trimmed.toLowerCase();
  const limit = Math.max(1, Math.min(100, maxResults));
  const matches: CodeSearchMatch[] = [];
  const entries = listWorkspaceFiles(workspaceRoot, policyGuard, ".");

  for (const entry of entries) {
    if (entry.type !== "file") continue;
    if (matches.length >= limit) break;

    const readDecision = policyGuard.canRead(entry.path);
    if (!readDecision.allowed) continue;

    const absPath = policyGuard.resolveSafeAbsolutePath(entry.path);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(absPath);
    } catch {
      continue;
    }
    if (stat.size > MAX_SEARCH_FILE_BYTES) continue;

    let raw: Buffer;
    try {
      raw = fs.readFileSync(absPath);
    } catch {
      continue;
    }

    // Skip binary files (null byte heuristic)
    if (raw.includes(0)) continue;

    const lines = raw.toString("utf8").split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      if (lines[idx].toLowerCase().includes(needle)) {
        matches.push({
          path: entry.path,
          line: idx + 1,
          preview: lines[idx].trim().slice(0, 180),
          permission: readDecision.permission,
        });
        if (matches.length >= limit) break;
      }
    }
  }

  return matches;
}

export function readWorkspaceFile(
  policyGuard: PolicyGuard,
  relPath: string,
  startLine?: number,
  endLine?: number,
): { content: string; totalLines: number; permission: "EDITABLE" | "LOCKED" | "HIDDEN" } {
  const decision = policyGuard.canRead(relPath);
  if (!decision.allowed) {
    const err = new Error(`${decision.code}: ${decision.reason}`);
    (err as Error & { code?: string }).code = decision.code;
    throw err;
  }

  const absPath = policyGuard.resolveSafeAbsolutePath(decision.normalizedPath);
  if (!fs.existsSync(absPath)) {
    const err = new Error(`FILE_NOT_FOUND: Không tìm thấy tệp "${decision.normalizedPath}".`);
    (err as Error & { code?: string }).code = "FILE_NOT_FOUND";
    throw err;
  }
  if (fs.statSync(absPath).isDirectory()) {
    const err = new Error(`IS_DIRECTORY: "${decision.normalizedPath}" là thư mục, không phải tệp.`);
    (err as Error & { code?: string }).code = "IS_DIRECTORY";
    throw err;
  }

  const rawText = fs.readFileSync(absPath, "utf8");
  const allLines = rawText.split(/\r?\n/);
  const totalLines = allLines.length;

  const start = Math.max(1, Math.floor(startLine ?? 1));
  const requestedEnd = Math.min(totalLines, Math.floor(endLine ?? start + MAX_READ_LINES - 1));
  const clampedEnd = Math.min(requestedEnd, start + MAX_READ_LINES - 1);

  const slice = allLines.slice(start - 1, Math.max(start - 1, clampedEnd));
  const numbered = slice.map((line, i) => `${start + i}: ${line}`).join("\n");

  return {
    content: numbered,
    totalLines,
    permission: decision.permission,
  };
}

export class PolicyDeniedError extends Error {
  readonly code: string;
  readonly normalizedPath: string;

  constructor(code: string, normalizedPath: string, message: string) {
    super(message);
    this.name = "PolicyDeniedError";
    this.code = code;
    this.normalizedPath = normalizedPath;
  }
}

export function patchWorkspaceFile(
  policyGuard: PolicyGuard,
  relPath: string,
  searchBlock: string,
  replaceBlock: string,
): { bytesWritten: number; normalizedPath: string } {
  // Pre-check path permission before touching disk
  const preDecision = policyGuard.assertWritable(relPath);
  if (!preDecision.allowed) {
    throw new PolicyDeniedError(preDecision.code, preDecision.normalizedPath, preDecision.reason);
  }

  const absPath = policyGuard.resolveSafeAbsolutePath(preDecision.normalizedPath);
  const exists = fs.existsSync(absPath);

  let nextContent: string;
  if (!exists) {
    if (!policyGuard.getManifest().permissions.allowCreateFiles) {
      throw new PolicyDeniedError(
        "CREATE_NOT_ALLOWED",
        preDecision.normalizedPath,
        `Policy Manifest không cho phép tạo mới tệp "${preDecision.normalizedPath}".`,
      );
    }
    if (searchBlock.trim().length > 0) {
      throw new Error(
        `PATCH_TARGET_MISSING: Tệp "${preDecision.normalizedPath}" chưa tồn tại. Để tạo tệp mới, truyền searchBlock rỗng.`,
      );
    }
    nextContent = replaceBlock;
  } else {
    if (fs.statSync(absPath).isDirectory()) {
      throw new Error(
        `IS_DIRECTORY: "${preDecision.normalizedPath}" là thư mục, không thể áp dụng patch_file.`,
      );
    }
    const currentContent = fs.readFileSync(absPath, "utf8");
    const usesCrlf = currentContent.includes("\r\n");
    const normalizedCurrent = currentContent.replace(/\r\n/g, "\n");
    const normalizedSearch = searchBlock.replace(/\r\n/g, "\n");
    const normalizedReplace = replaceBlock.replace(/\r\n/g, "\n");

    if (normalizedSearch.length === 0) {
      throw new Error(
        `INVALID_PATCH: searchBlock không được rỗng khi chỉnh sửa tệp đã tồn tại "${preDecision.normalizedPath}".`,
      );
    }

    const firstIndex = normalizedCurrent.indexOf(normalizedSearch);
    if (firstIndex === -1) {
      throw new Error(
        `PATCH_MISMATCH: Không tìm thấy đoạn searchBlock chính xác trong "${preDecision.normalizedPath}". Hãy dùng read_file để đọc lại nội dung chính xác.`,
      );
    }

    const secondIndex = normalizedCurrent.indexOf(normalizedSearch, firstIndex + 1);
    if (secondIndex !== -1) {
      throw new Error(
        `PATCH_AMBIGUOUS: searchBlock khớp nhiều hơn 1 vị trí trong "${preDecision.normalizedPath}". Hãy cung cấp thêm ngữ cảnh để khớp duy nhất.`,
      );
    }

    const updatedUnix =
      normalizedCurrent.slice(0, firstIndex) +
      normalizedReplace +
      normalizedCurrent.slice(firstIndex + normalizedSearch.length);
    nextContent = usesCrlf ? updatedUnix.replace(/\n/g, "\r\n") : updatedUnix;
  }

  // Final PolicyGuard check including maxFileSizeBytes on resulting content
  const finalDecision = policyGuard.assertWritable(relPath, nextContent);
  if (!finalDecision.allowed) {
    throw new PolicyDeniedError(
      finalDecision.code,
      finalDecision.normalizedPath,
      finalDecision.reason,
    );
  }

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, nextContent, "utf8");

  return {
    bytesWritten: Buffer.byteLength(nextContent, "utf8"),
    normalizedPath: finalDecision.normalizedPath,
  };
}
