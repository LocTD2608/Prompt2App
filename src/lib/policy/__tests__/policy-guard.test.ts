import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PolicyGuard } from "../policy-guard";
import { PolicyManifestSchema, type PolicyManifest } from "../schema";

function makeTestPolicy(overrides?: Partial<PolicyManifest["permissions"]>): PolicyManifest {
  return PolicyManifestSchema.parse({
    version: "1.0",
    projectId: "enterprise-portal-base",
    name: "Enterprise Customer Portal",
    runtime: {
      dockerfilePath: "Dockerfile",
      baseImage: "node:22-alpine",
      containerPort: 3000,
      installCommand: "npm install",
      devCommand: "npm run dev",
      buildCheckCommand: "npm run typecheck && npm run build",
      healthcheckPath: "/",
    },
    permissions: {
      editableGlobs: [
        "src/config/branding.ts",
        "src/themes/**",
        "src/components/custom/**",
        "src/pages/landing/**",
      ],
      lockedGlobs: [
        "src/core/**",
        "src/auth/**",
        "src/billing/**",
        ".env*",
        "package.json",
        "pnpm-lock.yaml",
        "next.config.*",
        "Dockerfile*",
        "prompt2app.policy.json",
      ],
      hiddenFromReadGlobs: [
        ".env*",
        "**/*.pem",
        "**/*.key",
        "**/*secret*",
        ".git/**",
      ],
      allowCreateFiles: true,
      allowDeleteFiles: false,
      maxFileSizeBytes: 200_000,
      maxChangedFilesPerRun: 10,
      ...overrides,
    },
  });
}

describe("PolicyGuard — 12 mandatory security & permission cases", () => {
  let tmpRoot: string;
  let workspaceRoot: string;
  let outsideFile: string;
  let guard: PolicyGuard;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "p2a-policy-test-"));
    workspaceRoot = path.join(tmpRoot, "workspace");
    outsideFile = path.join(tmpRoot, "outside-secret.txt");

    fs.mkdirSync(path.join(workspaceRoot, "src", "config"), { recursive: true });
    fs.mkdirSync(path.join(workspaceRoot, "src", "themes"), { recursive: true });
    fs.mkdirSync(path.join(workspaceRoot, "src", "components", "custom"), { recursive: true });
    fs.mkdirSync(path.join(workspaceRoot, "src", "core", "auth"), { recursive: true });
    fs.mkdirSync(path.join(workspaceRoot, "src", "core", "billing"), { recursive: true });
    fs.writeFileSync(outsideFile, "TOP_SECRET_OUTSIDE", "utf8");
    fs.writeFileSync(
      path.join(workspaceRoot, "src", "config", "branding.ts"),
      "export const BRAND = {};",
      "utf8",
    );
    fs.writeFileSync(
      path.join(workspaceRoot, "src", "core", "auth", "session.ts"),
      "export const LOCKED = true;",
      "utf8",
    );

    guard = new PolicyGuard(workspaceRoot, makeTestPolicy());
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  // Case 1
  it("1. allows writes matching editableGlobs allowlist", () => {
    const d1 = guard.assertWritable("src/config/branding.ts", "export const x = 1;");
    const d2 = guard.assertWritable("src/components/custom/Hero.tsx", "export function Hero() {}");

    expect(d1.allowed).toBe(true);
    expect(d1.code).toBe("ALLOWED");
    expect(d1.permission).toBe("EDITABLE");

    expect(d2.allowed).toBe(true);
    expect(d2.code).toBe("ALLOWED");
    expect(d2.permission).toBe("EDITABLE");
  });

  // Case 2
  it("2. normalizes Windows backslash separators to POSIX paths", () => {
    const decision = guard.assertWritable("src\\components\\custom\\Hero.tsx");
    expect(decision.allowed).toBe(true);
    expect(decision.code).toBe("ALLOWED");
    expect(decision.normalizedPath).toBe("src/components/custom/Hero.tsx");
  });

  // Case 3
  it("3. lockedGlobs ALWAYS win over editableGlobs (including normalized traversal into locked dir)", () => {
    const normalizedEscape = guard.assertWritable(
      "src/components/custom/../../core/auth/session.ts",
    );
    expect(normalizedEscape.allowed).toBe(false);
    expect(normalizedEscape.code).toBe("LOCKED_BY_POLICY");
    expect(normalizedEscape.normalizedPath).toBe("src/core/auth/session.ts");

    const overlappingGuard = new PolicyGuard(
      workspaceRoot,
      makeTestPolicy({
        editableGlobs: ["src/**"],
        lockedGlobs: ["src/core/**"],
      }),
    );
    const overlapDecision = overlappingGuard.assertWritable(
      "src/core/billing/payment-gateway.ts",
    );
    expect(overlapDecision.allowed).toBe(false);
    expect(overlapDecision.code).toBe("LOCKED_BY_POLICY");
  });

  // Case 4
  it("4. enforces Deny-by-Default for files outside editableGlobs", () => {
    const helper = guard.assertWritable("src/utils/helper.ts");
    const readme = guard.assertWritable("README.md");
    const pkg = guard.assertWritable("package.json");

    expect(helper.allowed).toBe(false);
    expect(helper.code).toBe("NOT_IN_ALLOWLIST");

    expect(readme.allowed).toBe(false);
    expect(readme.code).toBe("NOT_IN_ALLOWLIST");

    expect(pkg.allowed).toBe(false);
    expect(pkg.code).toBe("LOCKED_BY_POLICY");
  });

  // Case 5
  it("5. blocks Path Traversal escaping workspace root", () => {
    const d1 = guard.assertWritable("../../.env");
    const d2 = guard.assertWritable("src/themes/../../../etc/passwd");
    const d3 = guard.canRead("../../outside-secret.txt");

    expect(d1.allowed).toBe(false);
    expect(d1.code).toBe("PATH_TRAVERSAL");

    expect(d2.allowed).toBe(false);
    expect(d2.code).toBe("PATH_TRAVERSAL");

    expect(d3.allowed).toBe(false);
    expect(d3.code).toBe("PATH_TRAVERSAL");
  });

  // Case 6
  it("6. blocks absolute POSIX and Windows paths", () => {
    const posixAbs = guard.assertWritable("/etc/passwd");
    const winAbs = guard.assertWritable("C:\\Windows\\win.ini");
    const uncPath = guard.assertWritable("\\\\server\\share\\file.ts");

    expect(posixAbs.allowed).toBe(false);
    expect(posixAbs.code).toBe("INVALID_PATH");

    expect(winAbs.allowed).toBe(false);
    expect(winAbs.code).toBe("INVALID_PATH");

    expect(uncPath.allowed).toBe(false);
    expect(uncPath.code).toBe("INVALID_PATH");
  });

  // Case 7
  it("7. blocks null-byte and control character injection", () => {
    const nullByte = guard.assertWritable("src/config/branding.ts\0.png");
    const emptyPath = guard.assertWritable("   ");

    expect(nullByte.allowed).toBe(false);
    expect(nullByte.code).toBe("INVALID_PATH");

    expect(emptyPath.allowed).toBe(false);
    expect(emptyPath.code).toBe("INVALID_PATH");
  });

  // Case 8
  it("8. blocks symlink escaping outside workspaceRoot", () => {
    const evilLinkPath = path.join(workspaceRoot, "src", "themes", "evil.ts");
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideFile, evilLinkPath, "file");
      symlinkCreated = true;
    } catch {
      // On Windows without Developer Mode / SeCreateSymbolicLinkPrivilege, try directory junction
      const outsideDir = path.join(tmpRoot, "outside-dir");
      fs.mkdirSync(outsideDir, { recursive: true });
      const evilDirLink = path.join(workspaceRoot, "src", "themes", "evil-dir");
      fs.symlinkSync(outsideDir, evilDirLink, "junction");
      const dirEscape = guard.assertWritable("src/themes/evil-dir/escape.ts");
      expect(dirEscape.allowed).toBe(false);
      expect(dirEscape.code).toBe("SYMLINK_ESCAPE");
    }

    if (symlinkCreated) {
      const writeDecision = guard.assertWritable("src/themes/evil.ts", "pwned");
      const readDecision = guard.canRead("src/themes/evil.ts");
      expect(writeDecision.allowed).toBe(false);
      expect(writeDecision.code).toBe("SYMLINK_ESCAPE");
      expect(readDecision.allowed).toBe(false);
      expect(readDecision.code).toBe("SYMLINK_ESCAPE");
    }
  });

  // Case 9
  it("9. hides secret files from canRead via hiddenFromReadGlobs", () => {
    const env = guard.canRead(".env");
    const envLocal = guard.canRead(".env.local");
    const pem = guard.canRead("certs/server.pem");
    const gitCfg = guard.canRead(".git/config");

    for (const d of [env, envLocal, pem, gitCfg]) {
      expect(d.allowed).toBe(false);
      expect(d.code).toBe("HIDDEN_FILE");
      expect(d.permission).toBe("HIDDEN");
    }
  });

  // Case 10
  it("10. allows read-only access to locked core files for context while denying writes", () => {
    const readCore = guard.canRead("src/core/auth/session.ts");
    const writeCore = guard.assertWritable("src/core/auth/session.ts", "hacked");

    expect(readCore.allowed).toBe(true);
    expect(readCore.code).toBe("ALLOWED");
    expect(readCore.permission).toBe("LOCKED");

    expect(writeCore.allowed).toBe(false);
    expect(writeCore.code).toBe("LOCKED_BY_POLICY");
  });

  // Case 11
  it("11. enforces maxFileSizeBytes limit on writable files", () => {
    const exactLimit = "a".repeat(200_000);
    const overLimit = "a".repeat(200_001);

    expect(guard.assertWritable("src/config/branding.ts", exactLimit).allowed).toBe(true);

    const tooLarge = guard.assertWritable("src/config/branding.ts", overLimit);
    expect(tooLarge.allowed).toBe(false);
    expect(tooLarge.code).toBe("FILE_TOO_LARGE");
  });

  // Case 12
  it("12. prevents agent from modifying prompt2app.policy.json itself", () => {
    const decision = guard.assertWritable("prompt2app.policy.json", "{}");
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe("LOCKED_BY_POLICY");
  });

  // Case 13 (Hardening)
  it("13. blocks case-insensitive bypasses on locked & hidden rules (.ENV, .GIT, src/CORE/...)", () => {
    const overlappingGuard = new PolicyGuard(
      workspaceRoot,
      makeTestPolicy({
        editableGlobs: ["src/**"],
        lockedGlobs: ["src/core/**", "prompt2app.policy.json"],
      }),
    );

    expect(overlappingGuard.canRead(".ENV").allowed).toBe(false);
    expect(overlappingGuard.canRead(".ENV").code).toBe("HIDDEN_FILE");
    expect(overlappingGuard.canRead("certs/server.PEM").code).toBe("HIDDEN_FILE");
    expect(overlappingGuard.canRead(".GIT/config").code).toBe("HIDDEN_FILE");

    expect(overlappingGuard.assertWritable("src/CORE/auth/session.ts").allowed).toBe(false);
    expect(overlappingGuard.assertWritable("src/CORE/auth/session.ts").code).toBe("LOCKED_BY_POLICY");
    expect(overlappingGuard.assertWritable("Prompt2App.Policy.Json").code).toBe("LOCKED_BY_POLICY");
  });

  // Case 14 (Hardening)
  it("14. blocks Windows trailing-dot, trailing-space, and NTFS ADS (colon) path bypasses", () => {
    for (const badPath of [
      "prompt2app.policy.json.",
      "certs/server.pem.",
      "src/config/branding.ts ",
      "src/config/branding.ts::$DATA",
      "C:relative.ts",
    ]) {
      const readRes = guard.canRead(badPath);
      const writeRes = guard.assertWritable(badPath);
      expect(readRes.allowed).toBe(false);
      expect(readRes.code).toBe("INVALID_PATH");
      expect(writeRes.allowed).toBe(false);
      expect(writeRes.code).toBe("INVALID_PATH");
    }
  });

  // Case 15 (Hardening)
  it("15. blocks in-workspace symlinks/junctions redirecting from editable dir to locked or hidden targets", () => {
    const lockedJunction = path.join(workspaceRoot, "src", "components", "custom", "core-alias");
    fs.symlinkSync(
      path.join(workspaceRoot, "src", "core", "billing"),
      lockedJunction,
      process.platform === "win32" ? "junction" : "dir",
    );

    const writeThroughAlias = guard.assertWritable(
      "src/components/custom/core-alias/payment-gateway.ts",
      "pwned",
    );
    expect(writeThroughAlias.allowed).toBe(false);
    expect(writeThroughAlias.code).toBe("LOCKED_BY_POLICY");

    fs.mkdirSync(path.join(workspaceRoot, ".git"), { recursive: true });
    fs.writeFileSync(path.join(workspaceRoot, ".git", "config"), "[core]\n", "utf8");
    const gitJunction = path.join(workspaceRoot, "src", "components", "custom", "git-alias");
    fs.symlinkSync(
      path.join(workspaceRoot, ".git"),
      gitJunction,
      process.platform === "win32" ? "junction" : "dir",
    );

    const readThroughAlias = guard.canRead("src/components/custom/git-alias/config");
    expect(readThroughAlias.allowed).toBe(false);
    expect(readThroughAlias.code).toBe("HIDDEN_FILE");
  });
});
