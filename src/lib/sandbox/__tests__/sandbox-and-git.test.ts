import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createCheckpoint,
  exportSessionChanges,
  getChangedFiles,
  getDiffFromBase,
  initSessionRepo,
  listCheckpoints,
  rollbackToCheckpoint,
} from "../../git/git-ops";
import { PolicyGuard } from "../../policy/policy-guard";
import { loadPolicyManifest } from "../../policy/schema";
import { buildDockerRunArgs, toDockerHostMountPath } from "../docker-provider";
import { PortAllocator } from "../port-allocator";
import {
  cloneBaseRepoSafely,
  listWorkspaceFiles,
  patchWorkspaceFile,
  PolicyDeniedError,
  readWorkspaceFile,
  searchWorkspaceCode,
} from "../workspace-fs";

const SAMPLE_APP_DIR = path.resolve(process.cwd(), "sample-base-app");
const SAMPLE_POLICY_PATH = path.join(SAMPLE_APP_DIR, "prompt2app.policy.json");

describe("PortAllocator", () => {
  it("allocates unique ports, skips busy TCP ports, and releases cleanly", async () => {
    // Bind a real ephemeral localhost port to verify collision avoidance
    const busyServer = net.createServer();
    await new Promise<void>((resolve) => busyServer.listen(0, "127.0.0.1", resolve));
    const addr = busyServer.address();
    const busyPort = typeof addr === "object" && addr ? addr.port : 49000;

    try {
      const allocator = new PortAllocator({
        startPort: busyPort,
        endPort: busyPort + 2,
      });

      const first = await allocator.allocate();
      expect(first).not.toBe(busyPort);
      expect(allocator.getAllocatedPorts()).toContain(first);

      const second = await allocator.allocate();
      expect(second).not.toBe(first);
      expect(second).not.toBe(busyPort);

      await expect(allocator.allocate()).rejects.toThrow(/Không còn cổng khả dụng/);

      allocator.release(first);
      const reused = await allocator.allocate();
      expect(reused).toBe(first);
    } finally {
      await new Promise<void>((resolve) => busyServer.close(() => resolve()));
    }
  });
});

describe("DockerSandboxProvider — buildDockerRunArgs security flags", () => {
  it("enforces localhost binding, resource caps, network & env allowlist filtering", () => {
    const policy = loadPolicyManifest(SAMPLE_POLICY_PATH);
    const args = buildDockerRunArgs({
      containerName: "p2a-sess-123",
      previewPort: 4105,
      workspacePath: "/tmp/p2a/sess-123/repo",
      imageTag: "p2a-base-enterprise-portal-base:latest",
      policy,
      usePrebuiltNodeModulesVolume: true,
      envVars: {
        VITE_APP_NAME: "CustomPortal",
        SUPER_SECRET_KEY: "should-never-be-passed",
      },
    });

    expect(args).toContain("127.0.0.1:4105:3000");
    expect(args).toContain("--memory=1536m");
    expect(args).toContain("--cpus=1.5");
    expect(args).toContain("--pids-limit=256");
    expect(args).toContain("/workspace/node_modules");
    expect(args).toContain("VITE_APP_NAME=CustomPortal");
    expect(args.join(" ")).not.toContain("SUPER_SECRET_KEY");
  });

  it("handles compound devCommand safely without breaking on exec prefix and translates SANDBOX_HOST_ROOT", () => {
    const policy = loadPolicyManifest(SAMPLE_POLICY_PATH);
    const compoundPolicy = {
      ...policy,
      runtime: {
        ...policy.runtime,
        devCommand: "npm run codegen && npm run dev",
      },
    };

    const prevSandboxRoot = process.env.SANDBOX_ROOT;
    const prevHostRoot = process.env.SANDBOX_HOST_ROOT;
    try {
      const fakeContainerRoot = path.resolve(os.tmpdir(), "p2a-container-sandboxes");
      process.env.SANDBOX_ROOT = fakeContainerRoot;
      process.env.SANDBOX_HOST_ROOT = "/srv/host-sandboxes";

      const workspace = path.join(fakeContainerRoot, "sess-99", "repo");
      expect(toDockerHostMountPath(workspace)).toBe("/srv/host-sandboxes/sess-99/repo");

      const args = buildDockerRunArgs({
        containerName: "p2a-sess-99",
        previewPort: 4109,
        workspacePath: workspace,
        imageTag: "p2a-base-enterprise-portal-base:abc123",
        policy: compoundPolicy,
        usePrebuiltNodeModulesVolume: true,
      });

      expect(args).toContain("/srv/host-sandboxes/sess-99/repo:/workspace");
      const bootScript = args[args.length - 1];
      expect(bootScript).toContain("npm run codegen && npm run dev");
      expect(bootScript).not.toContain("exec npm run codegen");
    } finally {
      if (prevSandboxRoot === undefined) delete process.env.SANDBOX_ROOT;
      else process.env.SANDBOX_ROOT = prevSandboxRoot;
      if (prevHostRoot === undefined) delete process.env.SANDBOX_HOST_ROOT;
      else process.env.SANDBOX_HOST_ROOT = prevHostRoot;
    }
  });
});

describe("Workspace FS + GitOps end-to-end on cloned sample-base-app", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("clones sample-base-app without touching source, enforces PolicyGuard on patch, supports Git checkpoint/rollback/export", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "p2a-git-test-"));
    tempDirs.push(tmpDir);

    const workspacePath = path.join(tmpDir, "repo");
    const exportDir = path.join(tmpDir, "exports");
    const policy = loadPolicyManifest(SAMPLE_POLICY_PATH);

    cloneBaseRepoSafely(SAMPLE_APP_DIR, workspacePath);
    const baseCkpt = await initSessionRepo(workspacePath, "custom/test-sess");
    expect(baseCkpt.sha).toMatch(/^[0-9a-f]{40}$/);

    // Add a dummy .env inside workspace to prove hiddenFromReadGlobs filters it out
    fs.writeFileSync(path.join(workspacePath, ".env"), "DB_PASSWORD=topsecret\n", "utf8");

    const guard = new PolicyGuard(workspacePath, policy);

    const listed = listWorkspaceFiles(workspacePath, guard, ".");
    expect(listed.some((f) => f.path === ".env")).toBe(false);
    expect(listed.some((f) => f.path === "src/config/branding.ts" && f.permission === "EDITABLE")).toBe(true);
    expect(listed.some((f) => f.path === "src/core/billing/payment-gateway.ts" && f.permission === "LOCKED")).toBe(true);

    // Search must ignore .env
    const secretHits = searchWorkspaceCode(workspacePath, guard, "DB_PASSWORD");
    expect(secretHits).toHaveLength(0);

    // Search finds branding
    const brandHits = searchWorkspaceCode(workspacePath, guard, "NovaCorp Enterprise");
    expect(brandHits.some((m) => m.path === "src/config/branding.ts")).toBe(true);

    // Read locked core file works (read-only), patch locked core file MUST fail with PolicyDeniedError
    const coreRead = readWorkspaceFile(guard, "src/core/billing/payment-gateway.ts", 1, 20);
    expect(coreRead.permission).toBe("LOCKED");
    expect(coreRead.content).toContain("NAPAS-Enterprise-PCI");

    expect(() =>
      patchWorkspaceFile(
        guard,
        "src/core/billing/payment-gateway.ts",
        "require3DSecure: true,",
        "require3DSecure: false,",
      ),
    ).toThrow(PolicyDeniedError);

    // Patch editable branding.ts succeeds
    const patched = patchWorkspaceFile(
      guard,
      "src/config/branding.ts",
      'primaryColor: "#2563eb",',
      'primaryColor: "#059669",',
    );
    expect(patched.bytesWritten).toBeGreaterThan(0);

    // Original sample-base-app MUST remain untouched
    const originalBranding = fs.readFileSync(
      path.join(SAMPLE_APP_DIR, "src", "config", "branding.ts"),
      "utf8",
    );
    expect(originalBranding).toContain('primaryColor: "#2563eb"');

    // Create Git Checkpoint
    const ckpt2 = await createCheckpoint(workspacePath, "feat(custom): green branding");
    expect(ckpt2.sha).not.toBe(baseCkpt.sha);

    const checkpoints = await listCheckpoints(workspacePath);
    expect(checkpoints).toHaveLength(2);

    const changed = await getChangedFiles(workspacePath);
    expect(changed).toEqual(["src/config/branding.ts"]);

    const diff = await getDiffFromBase(workspacePath);
    expect(diff).toContain('-  primaryColor: "#2563eb",');
    expect(diff).toContain('+  primaryColor: "#059669",');

    // Export handover patch + summary
    const exported = await exportSessionChanges({
      workspacePath,
      exportDir,
      branchName: "custom/test-sess",
      baseBranch: "main",
      summary: "Đã đổi màu thương hiệu sang xanh ngọc.",
      createPr: false,
    });
    expect(fs.existsSync(exported.patchFilePath)).toBe(true);
    expect(fs.readFileSync(exported.patchFilePath, "utf8")).toContain("#059669");

    // Reject invalid SHA on rollback
    await expect(rollbackToCheckpoint(workspacePath, "not-a-sha; rm -rf /")).rejects.toThrow();

    // Rollback to base snapshot restores original branding color
    await rollbackToCheckpoint(workspacePath, baseCkpt.sha);
    const rolledBackText = fs.readFileSync(
      path.join(workspacePath, "src", "config", "branding.ts"),
      "utf8",
    );
    expect(rolledBackText).toContain('primaryColor: "#2563eb"');
    expect(await getChangedFiles(workspacePath)).toEqual([]);

    // Reading/patching a directory or missing file returns clean error codes
    expect(() => readWorkspaceFile(guard, "src/components/custom")).toThrow(/IS_DIRECTORY/);
    expect(() => readWorkspaceFile(guard, "src/config/does-not-exist.ts")).toThrow(/FILE_NOT_FOUND/);
    expect(() =>
      patchWorkspaceFile(guard, "src/components/custom", "a", "b"),
    ).toThrow(/IS_DIRECTORY/);

    // Invalid GITHUB_REPO format is rejected safely without calling GitHub API
    const prevToken = process.env.GITHUB_TOKEN;
    const prevRepo = process.env.GITHUB_REPO;
    try {
      process.env.GITHUB_TOKEN = "ghp_secret_test_token";
      process.env.GITHUB_REPO = "https://evil.example/../../pwn";
      const prAttempt = await exportSessionChanges({
        workspacePath,
        exportDir,
        branchName: "custom/test-sess",
        baseBranch: "main",
        summary: "Test invalid repo guard",
        createPr: true,
      });
      expect(prAttempt.pullRequestUrl).toBeUndefined();
      expect(prAttempt.prWarning).toMatch(/Định dạng GITHUB_REPO không hợp lệ/);
      expect(prAttempt.prWarning).not.toContain("ghp_secret_test_token");
    } finally {
      if (prevToken === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = prevToken;
      if (prevRepo === undefined) delete process.env.GITHUB_REPO;
      else process.env.GITHUB_REPO = prevRepo;
    }
  });
});
