import React from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import EnterpriseStudioPage from "@/app/page";
import LoginPage from "@/app/login/page";
import { ChatPanel } from "@/components/ChatPanel";
import { EventInspectorDrawer } from "@/components/EventInspectorDrawer";
import { PermissionExplorer } from "@/components/PermissionExplorer";
import { SandboxPreviewPanel } from "@/components/SandboxPreviewPanel";
import { SessionLauncher } from "@/components/SessionLauncher";
import { PolicyManifestSchema } from "@/lib/policy/schema";
import type { PolicyManifest, SandboxSession } from "@/lib/types";

vi.mock("../globals.css", () => ({}));

function withDeterminismSpies(fn: () => void) {
  const dateNowSpy = vi.spyOn(Date, "now");
  const randomSpy = vi.spyOn(Math, "random");
  const uuidSpy = vi.spyOn(globalThis.crypto, "randomUUID");
  const localeTimeSpy = vi.spyOn(Date.prototype, "toLocaleTimeString");
  const localeStringSpy = vi.spyOn(Date.prototype, "toLocaleString");
  const localeDateSpy = vi.spyOn(Date.prototype, "toLocaleDateString");

  try {
    fn();
    expect(dateNowSpy).not.toHaveBeenCalled();
    expect(randomSpy).not.toHaveBeenCalled();
    expect(uuidSpy).not.toHaveBeenCalled();
    expect(localeTimeSpy).not.toHaveBeenCalled();
    expect(localeStringSpy).not.toHaveBeenCalled();
    expect(localeDateSpy).not.toHaveBeenCalled();
  } finally {
    dateNowSpy.mockRestore();
    randomSpy.mockRestore();
    uuidSpy.mockRestore();
    localeTimeSpy.mockRestore();
    localeStringSpy.mockRestore();
    localeDateSpy.mockRestore();
  }
}

const mockPolicy: PolicyManifest = PolicyManifestSchema.parse({
  version: "1.0",
  projectId: "enterprise-portal-base",
  name: "Enterprise Customer Portal (Sample)",
  runtime: {
    baseImage: "node:20-alpine",
    devCommand: "npm run dev -- --host 0.0.0.0 --port 5173",
    buildCheckCommand: "npm run typecheck",
    containerPort: 5173,
    healthcheckPath: "/",
  },
  permissions: {
    editableGlobs: ["src/config/**", "src/components/custom/**"],
    lockedGlobs: ["src/core/**"],
  },
  git: {
    baseBranch: "main",
    branchPrefix: "ai-custom/",
    requireBuildPassBeforeCheckpoint: true,
  },
});

const mockSession: SandboxSession = {
  sessionId: "sess-ssr-test",
  projectId: "enterprise-portal-base",
  containerId: "cid-123",
  containerName: "p2a-sess-ssr-test",
  workspacePath: "/tmp/workspace",
  previewPort: 4100,
  previewUrl: "http://127.0.0.1:4100",
  branchName: "ai-custom/sess-ssr-test",
  createdAt: 1700000000000,
  status: "running",
};

describe("Hydration safety", () => {
  it("sets suppressHydrationWarning on both <html> and <body> in RootLayout", async () => {
    const { default: RootLayout } = await import("@/app/layout");
    const tree = RootLayout({ children: React.createElement("div", null, "ok") });
    expect(React.isValidElement(tree)).toBe(true);
    expect(tree.type).toBe("html");

    const htmlProps = tree.props as {
      suppressHydrationWarning?: boolean;
      children?: React.ReactElement<{ suppressHydrationWarning?: boolean }>;
    };
    expect(htmlProps.suppressHydrationWarning).toBe(true);
    expect(React.isValidElement(htmlProps.children)).toBe(true);
    expect(htmlProps.children?.type).toBe("body");
    expect(htmlProps.children?.props.suppressHydrationWarning).toBe(true);
  });

  it("renders EnterpriseStudioPage deterministically during SSR without non-deterministic calls", () => {
    withDeterminismSpies(() => {
      const firstHtml = renderToString(React.createElement(EnterpriseStudioPage));
      const secondHtml = renderToString(React.createElement(EnterpriseStudioPage));

      expect(firstHtml).toBe(secondHtml);
      expect(firstHtml).toContain("Prompt2App Enterprise Studio");
    });
  });

  it("renders populated SessionLauncher deterministically during SSR", () => {
    withDeterminismSpies(() => {
      const element = React.createElement(SessionLauncher, {
        projects: [
          {
            projectId: mockPolicy.projectId,
            name: mockPolicy.name,
            isSample: true,
            policy: mockPolicy,
          },
        ],
        activeSessions: [{ session: mockSession, policy: mockPolicy }],
        dockerStatus: { available: true, version: "27.0.0", osType: "linux" },
        isLoading: false,
        isStarting: false,
        isMutating: false,
        errorBanner: null,
        onRefresh: () => {},
        onStartSession: () => {},
        onAttachSession: () => {},
        onDestroySession: () => {},
      });

      const html1 = renderToString(element);
      const html2 = renderToString(element);

      expect(html1).toBe(html2);
      expect(html1).toContain("Enterprise Customer Portal (Sample)");
      expect(html1).toContain("ai-custom/sess-ssr-test");
    });
  });

  it("renders populated studio workspace panels deterministically during SSR", () => {
    withDeterminismSpies(() => {
      const chatElement = React.createElement(ChatPanel, {
        messages: [
          { id: "m1", role: "user", content: "Đổi màu chủ đạo", createdAt: 1700000000000 },
          { id: "m2", role: "assistant", content: "Đã lập kế hoạch.", createdAt: 1700000005000 },
        ],
        steps: [
          {
            id: "s1",
            name: "inspect_codebase",
            label: "Khám phá codebase",
            status: "done",
            startedAt: 1700000001000,
            finishedAt: 1700000002000,
          },
        ],
        toolCalls: [
          {
            id: "tc1",
            toolName: "apply_patch",
            args: '{"path":"src/core/billing/payment-gateway.ts"}',
            result: '{"ok":false,"errorCode":"POLICY_DENIED"}',
            status: "denied",
            timestamp: 1700000003000,
          },
        ],
        plan: {
          summary: "Cập nhật branding và từ chối vùng khóa",
          targetFiles: ["src/config/branding.ts"],
          blockedRequests: [
            { path: "src/core/billing/payment-gateway.ts", reason: "LOCKED" },
          ],
          steps: ["Sửa màu chủ đạo trong src/config/branding.ts"],
        },
        pendingInterrupt: { id: "int-1", reason: "human_approval" },
        isRunning: false,
        errorBanner: null,
        onSendPrompt: () => {},
        onApprovePlan: () => {},
        onRejectPlan: () => {},
        onAbort: () => {},
      });
      const chatHtml1 = renderToString(chatElement);
      const chatHtml2 = renderToString(chatElement);
      expect(chatHtml1).toBe(chatHtml2);
      expect(chatHtml1).toContain("AG-UI PLAN APPROVAL");

      const explorerElement = React.createElement(PermissionExplorer, {
        files: [
          { path: "src/config/branding.ts", type: "file", permission: "EDITABLE" },
          { path: "src/core/billing/payment-gateway.ts", type: "file", permission: "LOCKED" },
        ],
        changedFiles: ["src/config/branding.ts"],
        checkpoints: [
          {
            sha: "abcdef1234567890",
            message: "[Prompt2App] Update branding",
            createdAt: 1700000000000,
            changedFiles: ["src/config/branding.ts"],
          },
        ],
        isBusy: false,
        onRollback: () => {},
        onReadFile: async () => null,
      });
      const explorerHtml1 = renderToString(explorerElement);
      const explorerHtml2 = renderToString(explorerElement);
      expect(explorerHtml1).toBe(explorerHtml2);
      expect(explorerHtml1).toContain("Phân quyền tệp");

      const previewElement = React.createElement(SandboxPreviewPanel, {
        session: mockSession,
        previewRevision: 2,
        changedFiles: ["src/config/branding.ts"],
        diffText: "+const color = '#10b981';",
        logs: "Vite ready on 5173",
        lastBuildCheck: { ok: true, output: "OK", exitCode: 0, checkedAt: 1700000000000 },
        lastExport: {
          branchName: "ai-custom/sess-ssr-test",
          commitSha: "abcdef1234567890",
          diffText: "+const color = '#10b981';",
          patchFilePath: "/tmp/export.patch",
          changedFiles: ["src/config/branding.ts"],
        },
        isBusy: false,
        onReloadPreview: () => {},
        onRefreshSession: () => {},
        onApproveExport: async () => null,
      });
      const previewHtml1 = renderToString(previewElement);
      const previewHtml2 = renderToString(previewElement);
      expect(previewHtml1).toBe(previewHtml2);
      expect(previewHtml1).toContain("http://127.0.0.1:4100?rev=2");
      expect(previewHtml1).toContain("Build OK");
    });
  });

  it("renders EventInspectorDrawer deterministically during SSR when closed and when open with events", () => {
    withDeterminismSpies(() => {
      const sampleEvents = [
        {
          id: "ev-1",
          type: "RUN_STARTED",
          timestamp: Date.UTC(2026, 0, 1, 9, 5, 3),
          payload: { runId: "r1" },
        },
        {
          id: "ev-invalid",
          type: "CUSTOM",
          timestamp: Number.NaN,
          payload: {},
        },
      ];

      const closedDrawerHtml = renderToString(
        React.createElement(EventInspectorDrawer, {
          open: false,
          events: sampleEvents,
          onClose: () => {},
        }),
      );
      expect(closedDrawerHtml).toBe("");

      const openDrawerElement = React.createElement(EventInspectorDrawer, {
        open: true,
        events: sampleEvents,
        onClose: () => {},
      });
      const openHtml1 = renderToString(openDrawerElement);
      const openHtml2 = renderToString(openDrawerElement);

      expect(openHtml1).toBe(openHtml2);
      expect(openHtml1).toContain("09:05:03 UTC");
      expect(openHtml1).toContain("--:--:--");
    });
  });

  it("renders LoginPage and customerMode panels deterministically during SSR", () => {
    withDeterminismSpies(() => {
      const loginHtml1 = renderToString(React.createElement(LoginPage));
      const loginHtml2 = renderToString(React.createElement(LoginPage));
      expect(loginHtml1).toBe(loginHtml2);
      expect(loginHtml1).toContain("Prompt2App Enterprise Studio");

      const custChat = renderToString(
        React.createElement(ChatPanel, {
          messages: [{ id: "m1", role: "assistant", content: "Xin chào", createdAt: 1700000000000 }],
          steps: [],
          toolCalls: [],
          plan: {
            summary: "Đổi màu thương hiệu",
            targetFiles: ["src/config/branding.ts"],
            blockedRequests: [],
            steps: ["Cập nhật màu chủ đạo"],
          },
          pendingInterrupt: { id: "int-cust", reason: "confirmation" },
          isRunning: false,
          errorBanner: null,
          customerMode: true,
          onSendPrompt: () => {},
          onApprovePlan: () => {},
          onRejectPlan: () => {},
          onAbort: () => {},
        }),
      );
      expect(custChat).toContain("Trợ lý tùy biến giao diện");
      expect(custChat).not.toContain("src/config/branding.ts");

      const adminAuditPreview = renderToString(
        React.createElement(SandboxPreviewPanel, {
          session: mockSession,
          previewRevision: 1,
          changedFiles: [],
          diffText: "",
          logs: "",
          lastBuildCheck: null,
          lastExport: null,
          isBusy: false,
          auditEntries: [
            {
              timestamp: Date.UTC(2026, 0, 1, 10, 0, 0),
              isoTime: "2026-01-01T10:00:00.000Z",
              sessionId: "sess-ssr-test",
              actorRole: "admin",
              actorId: "admin1",
              action: "SESSION_CREATED",
              summary: "Tạo phiên",
            },
          ],
          onReloadPreview: () => {},
          onRefreshSession: () => {},
          onApproveExport: async () => null,
        }),
      );
      expect(adminAuditPreview).toContain("Audit Log");
      expect(adminAuditPreview).toContain("1");
    });
  });
});
