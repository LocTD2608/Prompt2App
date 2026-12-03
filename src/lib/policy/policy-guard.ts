import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import type { FilePermissionState, PolicyManifest } from "./schema";

export type { FilePermissionState };

export type PolicyDecisionCode =
  | "ALLOWED"
  | "INVALID_PATH"
  | "PATH_TRAVERSAL"
  | "SYMLINK_ESCAPE"
  | "HIDDEN_FILE"
  | "LOCKED_BY_POLICY"
  | "NOT_IN_ALLOWLIST"
  | "FILE_TOO_LARGE";

export interface PolicyDecision {
  allowed: boolean;
  normalizedPath: string;
  permission: FilePermissionState;
  code: PolicyDecisionCode;
  reason: string;
  matchedRule?: string;
}

interface CompiledRule {
  pattern: string;
  match: (input: string) => boolean;
}

function compileRules(globs: string[], nocase = false): CompiledRule[] {
  return globs.map((pattern) => {
    const posixPattern = pattern.replace(/\\/g, "/");
    return {
      pattern: posixPattern,
      match: picomatch(posixPattern, { dot: true, nocase }),
    };
  });
}

function findMatchingRule(rules: CompiledRule[], target: string): string | undefined {
  for (const rule of rules) {
    if (rule.match(target)) {
      return rule.pattern;
    }
  }
  return undefined;
}

function isPathInsideRoot(candidateReal: string, rootReal: string): boolean {
  const isWin = process.platform === "win32";
  const a = isWin ? candidateReal.toLowerCase() : candidateReal;
  const b = isWin ? rootReal.toLowerCase() : rootReal;
  if (a === b) return true;
  const prefix = b.endsWith(path.sep) ? b : `${b}${path.sep}`;
  return a.startsWith(prefix);
}

export class PolicyGuard {
  private readonly workspaceRoot: string;
  private readonly policy: PolicyManifest;
  private readonly editableRules: CompiledRule[];
  private readonly lockedRules: CompiledRule[];
  private readonly hiddenRules: CompiledRule[];

  constructor(workspaceRoot: string, policy: PolicyManifest) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.policy = policy;
    this.editableRules = compileRules(policy.permissions.editableGlobs, false);
    // Defense-in-depth: match locked and hidden rules case-insensitively so case-insensitive
    // filesystems (Windows NTFS, macOS APFS, SMB mounts) can never bypass deny rules via .ENV or src/CORE/...
    this.lockedRules = compileRules(policy.permissions.lockedGlobs, true);
    this.hiddenRules = compileRules(policy.permissions.hiddenFromReadGlobs, true);
  }

  getManifest(): PolicyManifest {
    return this.policy;
  }

  getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  private validateAndNormalize(
    rawPath: string,
    allowRootDot = false,
  ):
    | {
        ok: true;
        normalizedPath: string;
        realNormalizedPath: string;
        resolvedAbsolute: string;
      }
    | { ok: false; decision: PolicyDecision } {
    if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
      return {
        ok: false,
        decision: {
          allowed: false,
          normalizedPath: "",
          permission: "LOCKED",
          code: "INVALID_PATH",
          reason: "Đường dẫn tệp rỗng hoặc không hợp lệ.",
        },
      };
    }

    // Step 1: Block null bytes, control chars, colons (Windows drives & NTFS ADS), absolute POSIX/UNC paths
    if (
      rawPath.includes("\0") ||
      /[\x00-\x1f]/.test(rawPath) ||
      rawPath.startsWith("/") ||
      rawPath.startsWith("\\") ||
      rawPath.includes(":")
    ) {
      return {
        ok: false,
        decision: {
          allowed: false,
          normalizedPath: "",
          permission: "LOCKED",
          code: "INVALID_PATH",
          reason: "Đường dẫn chứa ký tự cấm hoặc là đường dẫn tuyệt đối ngoài workspace.",
        },
      };
    }

    // Block Windows Win32 silent trailing dot / trailing space normalization bypasses
    // (e.g. "prompt2app.policy.json." or ".env " resolving to protected files on NTFS)
    const rawSegments = rawPath.replace(/\\/g, "/").split("/");
    for (const seg of rawSegments) {
      if (seg === "" || seg === "." || seg === "..") continue;
      if (/[.\s]$/.test(seg)) {
        return {
          ok: false,
          decision: {
            allowed: false,
            normalizedPath: "",
            permission: "LOCKED",
            code: "INVALID_PATH",
            reason: `Đoạn đường dẫn "${seg}" kết thúc bằng dấu chấm hoặc khoảng trắng (bị chặn chống bypass hệ điều hành).`,
          },
        };
      }
    }

    // Step 2: Normalize to POSIX separators
    const posixRaw = rawPath.replace(/\\/g, "/");
    let normalized = path.posix.normalize(posixRaw);

    if (normalized === ".") {
      if (allowRootDot) {
        return {
          ok: true,
          normalizedPath: ".",
          realNormalizedPath: ".",
          resolvedAbsolute: this.workspaceRoot,
        };
      }
      return {
        ok: false,
        decision: {
          allowed: false,
          normalizedPath: ".",
          permission: "LOCKED",
          code: "INVALID_PATH",
          reason: "Đường dẫn phải trỏ tới một tệp cụ thể trong workspace.",
        },
      };
    }

    // Strip leading "./" or trailing "/"
    normalized = normalized.replace(/^\.\//, "").replace(/\/+$/, "");

    // Step 3: Block path traversal escaping workspace root
    if (
      normalized === ".." ||
      normalized.startsWith("../") ||
      normalized.includes("/../") ||
      normalized.startsWith("/")
    ) {
      return {
        ok: false,
        decision: {
          allowed: false,
          normalizedPath: normalized,
          permission: "LOCKED",
          code: "PATH_TRAVERSAL",
          reason: `Phát hiện vượt rào thư mục (Path Traversal): "${rawPath}".`,
        },
      };
    }

    // Step 4: Verify resolved path and existing symlinks/junctions cannot escape workspaceRoot
    // AND resolve real target path inside workspace to block in-workspace symlink bypasses
    const resolvedAbsolute = path.resolve(this.workspaceRoot, ...normalized.split("/"));
    if (!isPathInsideRoot(resolvedAbsolute, this.workspaceRoot)) {
      return {
        ok: false,
        decision: {
          allowed: false,
          normalizedPath: normalized,
          permission: "LOCKED",
          code: "PATH_TRAVERSAL",
          reason: `Đường dẫn "${rawPath}" thoát ra ngoài workspace root.`,
        },
      };
    }

    const symlinkResult = this.resolveRealRelativePath(resolvedAbsolute, normalized);
    if (!symlinkResult.ok) {
      return { ok: false, decision: symlinkResult.decision };
    }

    return {
      ok: true,
      normalizedPath: normalized,
      realNormalizedPath: symlinkResult.realNormalizedPath,
      resolvedAbsolute,
    };
  }

  private resolveRealRelativePath(
    resolvedAbsolute: string,
    normalizedPath: string,
  ): { ok: true; realNormalizedPath: string } | { ok: false; decision: PolicyDecision } {
    if (!fs.existsSync(this.workspaceRoot)) {
      return { ok: true, realNormalizedPath: normalizedPath };
    }

    let rootReal: string;
    try {
      rootReal = fs.realpathSync(this.workspaceRoot);
    } catch {
      return { ok: true, realNormalizedPath: normalizedPath };
    }

    // Walk up from target until we hit an existing filesystem entry (file, symlink, junction, or parent dir)
    let cursor = resolvedAbsolute;
    while (true) {
      let exists = false;
      try {
        fs.lstatSync(cursor);
        exists = true;
      } catch {
        exists = false;
      }

      if (exists) {
        const trailingRel = path.relative(cursor, resolvedAbsolute);
        try {
          const cursorReal = fs.realpathSync(cursor);
          if (!isPathInsideRoot(cursorReal, rootReal)) {
            return {
              ok: false,
              decision: {
                allowed: false,
                normalizedPath,
                permission: "LOCKED",
                code: "SYMLINK_ESCAPE",
                reason: `Phát hiện symlink thoát khỏi workspace root tại "${normalizedPath}".`,
              },
            };
          }
          const realTargetAbs = trailingRel ? path.resolve(cursorReal, trailingRel) : cursorReal;
          if (!isPathInsideRoot(realTargetAbs, rootReal)) {
            return {
              ok: false,
              decision: {
                allowed: false,
                normalizedPath,
                permission: "LOCKED",
                code: "SYMLINK_ESCAPE",
                reason: `Phát hiện symlink thoát khỏi workspace root tại "${normalizedPath}".`,
              },
            };
          }
          const realRel = path.relative(rootReal, realTargetAbs).replace(/\\/g, "/");
          return {
            ok: true,
            realNormalizedPath: realRel || ".",
          };
        } catch {
          // Broken symlink pointing to non-existent target: inspect link target directly
          try {
            const linkTarget = fs.readlinkSync(cursor);
            const resolvedLink = path.resolve(path.dirname(cursor), linkTarget);
            const realTargetAbs = trailingRel
              ? path.resolve(resolvedLink, trailingRel)
              : resolvedLink;
            if (!isPathInsideRoot(realTargetAbs, rootReal)) {
              return {
                ok: false,
                decision: {
                  allowed: false,
                  normalizedPath,
                  permission: "LOCKED",
                  code: "SYMLINK_ESCAPE",
                  reason: `Phát hiện broken symlink trỏ ra ngoài workspace root tại "${normalizedPath}".`,
                },
              };
            }
            const realRel = path.relative(rootReal, realTargetAbs).replace(/\\/g, "/");
            return {
              ok: true,
              realNormalizedPath: realRel || ".",
            };
          } catch {
            return { ok: true, realNormalizedPath: normalizedPath };
          }
        }
      }

      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }

    return { ok: true, realNormalizedPath: normalizedPath };
  }

  classifyPath(relPath: string, isDir = false): FilePermissionState {
    const normalized = relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
    if (!normalized || normalized === ".") return "LOCKED";

    const probe = isDir ? `${normalized}/__probe__` : normalized;

    if (
      findMatchingRule(this.hiddenRules, normalized) ||
      (isDir && findMatchingRule(this.hiddenRules, probe))
    ) {
      return "HIDDEN";
    }

    if (
      findMatchingRule(this.lockedRules, normalized) ||
      (isDir && findMatchingRule(this.lockedRules, probe))
    ) {
      return "LOCKED";
    }

    if (
      findMatchingRule(this.editableRules, normalized) ||
      (isDir && findMatchingRule(this.editableRules, probe))
    ) {
      return "EDITABLE";
    }

    return "LOCKED";
  }

  isHidden(relPath: string, isDir = false): boolean {
    return this.classifyPath(relPath, isDir) === "HIDDEN";
  }

  validateDirectoryPath(relDir = "."): {
    ok: boolean;
    normalizedPath: string;
    resolvedAbsolute?: string;
    decision?: PolicyDecision;
  } {
    const checked = this.validateAndNormalize(relDir, true);
    if (!checked.ok) {
      return {
        ok: false,
        normalizedPath: checked.decision.normalizedPath,
        decision: checked.decision,
      };
    }
    if (
      (checked.normalizedPath !== "." && this.isHidden(checked.normalizedPath, true)) ||
      (checked.realNormalizedPath !== "." && this.isHidden(checked.realNormalizedPath, true))
    ) {
      return {
        ok: false,
        normalizedPath: checked.normalizedPath,
        decision: {
          allowed: false,
          normalizedPath: checked.normalizedPath,
          permission: "HIDDEN",
          code: "HIDDEN_FILE",
          reason: `Thư mục "${checked.normalizedPath}" bị ẩn bởi hiddenFromReadGlobs.`,
        },
      };
    }
    return {
      ok: true,
      normalizedPath: checked.normalizedPath,
      resolvedAbsolute: checked.resolvedAbsolute,
    };
  }

  canRead(relPath: string): PolicyDecision {
    const checked = this.validateAndNormalize(relPath, false);
    if (!checked.ok) return checked.decision;

    const { normalizedPath, realNormalizedPath } = checked;

    const hiddenRule =
      findMatchingRule(this.hiddenRules, normalizedPath) ??
      findMatchingRule(this.hiddenRules, realNormalizedPath);
    if (hiddenRule) {
      return {
        allowed: false,
        normalizedPath,
        permission: "HIDDEN",
        code: "HIDDEN_FILE",
        reason: `Tệp "${normalizedPath}" chứa dữ liệu nhạy cảm và bị chặn đọc bởi quy tắc "${hiddenRule}".`,
        matchedRule: hiddenRule,
      };
    }

    const permission =
      this.classifyPath(realNormalizedPath, false) === "LOCKED"
        ? "LOCKED"
        : this.classifyPath(normalizedPath, false);
    return {
      allowed: true,
      normalizedPath,
      permission,
      code: "ALLOWED",
      reason:
        permission === "EDITABLE"
          ? "Được phép đọc và chỉnh sửa theo Policy Manifest."
          : "Chỉ được phép đọc để tham khảo ngữ cảnh (cấm ghi).",
    };
  }

  assertWritable(relPath: string, nextContent?: string | Buffer): PolicyDecision {
    const checked = this.validateAndNormalize(relPath, false);
    if (!checked.ok) return checked.decision;

    const { normalizedPath, realNormalizedPath } = checked;

    // Locked globs ALWAYS win over editable globs (check BOTH logical path and symlink-resolved real path)
    const lockedRule =
      findMatchingRule(this.lockedRules, normalizedPath) ??
      findMatchingRule(this.lockedRules, realNormalizedPath);
    if (lockedRule) {
      return {
        allowed: false,
        normalizedPath,
        permission: "LOCKED",
        code: "LOCKED_BY_POLICY",
        reason: `Tệp "${normalizedPath}" thuộc vùng KHÓA cứng bởi quy tắc "${lockedRule}". Agent bị cấm chỉnh sửa.`,
        matchedRule: lockedRule,
      };
    }

    const hiddenRule =
      findMatchingRule(this.hiddenRules, normalizedPath) ??
      findMatchingRule(this.hiddenRules, realNormalizedPath);
    if (hiddenRule) {
      return {
        allowed: false,
        normalizedPath,
        permission: "HIDDEN",
        code: "HIDDEN_FILE",
        reason: `Tệp "${normalizedPath}" bị ẩn và cấm ghi bởi quy tắc "${hiddenRule}".`,
        matchedRule: hiddenRule,
      };
    }

    // Deny-by-default: BOTH logical path and real resolved path must match editableGlobs
    const editableRule = findMatchingRule(this.editableRules, normalizedPath);
    const realEditableRule = findMatchingRule(this.editableRules, realNormalizedPath);
    if (!editableRule || !realEditableRule) {
      return {
        allowed: false,
        normalizedPath,
        permission: "LOCKED",
        code: "NOT_IN_ALLOWLIST",
        reason: `Tệp "${normalizedPath}" không nằm trong danh sách editableGlobs (Deny-by-Default).`,
      };
    }

    // Enforce maxFileSizeBytes
    if (nextContent !== undefined) {
      const byteLength =
        typeof nextContent === "string"
          ? Buffer.byteLength(nextContent, "utf8")
          : nextContent.byteLength;
      if (byteLength > this.policy.permissions.maxFileSizeBytes) {
        return {
          allowed: false,
          normalizedPath,
          permission: "EDITABLE",
          code: "FILE_TOO_LARGE",
          reason: `Nội dung mới (${byteLength} bytes) vượt quá giới hạn maxFileSizeBytes (${this.policy.permissions.maxFileSizeBytes} bytes).`,
          matchedRule: editableRule,
        };
      }
    }

    return {
      allowed: true,
      normalizedPath,
      permission: "EDITABLE",
      code: "ALLOWED",
      reason: `Được phép chỉnh sửa theo quy tắc "${editableRule}".`,
      matchedRule: editableRule,
    };
  }

  resolveSafeAbsolutePath(relPath: string): string {
    const checked = this.validateAndNormalize(relPath, false);
    if (!checked.ok) {
      throw new Error(`${checked.decision.code}: ${checked.decision.reason}`);
    }
    return checked.resolvedAbsolute;
  }
}
