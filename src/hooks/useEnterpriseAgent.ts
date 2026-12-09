"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { HttpAgent, type AgentSubscriber } from "@ag-ui/client";
import type { BaseEvent, Interrupt } from "@ag-ui/core";
import type {
  ApprovalStatus,
  AuditEntry,
  AuthActor,
  ChatItem,
  CheckpointInfo,
  EnterpriseAgentState,
  EventLogItem,
  ExportResult,
  FileEntry,
  PolicyManifest,
  ProviderMode,
  SandboxSession,
  StepEntry,
  ToolCallLogItem,
} from "@/lib/types";

export interface AvailableProject {
  projectId: string;
  name: string;
  isSample: boolean;
  policy: PolicyManifest;
}

export interface ActiveSessionSummary {
  session: SandboxSession;
  policy: PolicyManifest;
  customerName?: string;
  approvalStatus?: ApprovalStatus;
  lastActivityAt?: number;
}

export interface DockerStatusInfo {
  available: boolean;
  version?: string;
  osType?: string;
  error?: string;
}

const STEP_LABELS: Record<string, string> = {
  inspect_codebase: "Khám phá codebase & đối chiếu PolicyGuard",
  apply_patches: "Áp dụng bản vá cục bộ (PolicyGuard)",
  verify_in_sandbox: "Kiểm tra typecheck & build trong Docker",
};

function makeEmptyAgentState(session?: SandboxSession): EnterpriseAgentState {
  return {
    sessionId: session?.sessionId ?? "",
    projectId: session?.projectId ?? "",
    previewUrl: session?.previewUrl ?? "",
    activeProvider: "mock",
    plan: null,
    pendingPrompt: null,
    changedFiles: [],
    lastBuildCheck: null,
    checkpoints: [],
  };
}

function cloneAgentState(raw: unknown, fallback?: SandboxSession): EnterpriseAgentState {
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<EnterpriseAgentState>;
  return {
    sessionId: s.sessionId ?? fallback?.sessionId ?? "",
    projectId: s.projectId ?? fallback?.projectId ?? "",
    previewUrl: s.previewUrl ?? fallback?.previewUrl ?? "",
    activeProvider: s.activeProvider ?? "mock",
    plan: s.plan
      ? {
          summary: s.plan.summary,
          targetFiles: [...(s.plan.targetFiles ?? [])],
          blockedRequests: [...(s.plan.blockedRequests ?? [])],
          steps: [...(s.plan.steps ?? [])],
        }
      : null,
    pendingPrompt: s.pendingPrompt ?? null,
    changedFiles: [...(s.changedFiles ?? [])],
    lastBuildCheck: s.lastBuildCheck ? { ...s.lastBuildCheck } : null,
    checkpoints: [...(s.checkpoints ?? [])],
  };
}

function safeRandomId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useEnterpriseAgent() {
  const agentRef = useRef<HttpAgent | null>(null);

  const [actor, setActor] = useState<AuthActor | null>(null);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);

  const [projects, setProjects] = useState<AvailableProject[]>([]);
  const [activeSessions, setActiveSessions] = useState<ActiveSessionSummary[]>([]);
  const [dockerStatus, setDockerStatus] = useState<DockerStatusInfo | null>(null);
  const [isLoadingProjects, setIsLoadingProjects] = useState(true);

  const [session, setSession] = useState<SandboxSession | null>(null);
  const [policy, setPolicy] = useState<PolicyManifest | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [checkpoints, setCheckpoints] = useState<CheckpointInfo[]>([]);
  const [changedFiles, setChangedFiles] = useState<string[]>([]);
  const [diffText, setDiffText] = useState("");
  const [logs, setLogs] = useState("");
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [approvalStatus, setApprovalStatus] = useState<ApprovalStatus>("editing");
  const [customerSubmissionMessage, setCustomerSubmissionMessage] = useState<string | null>(null);
  const [previewRevision, setPreviewRevision] = useState(0);

  const [isStartingSession, setIsStartingSession] = useState(false);
  const [isMutatingSession, setIsMutatingSession] = useState(false);
  const [lastExport, setLastExport] = useState<ExportResult | null>(null);

  const [agentState, setAgentState] = useState<EnterpriseAgentState>(() =>
    makeEmptyAgentState(),
  );
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [steps, setSteps] = useState<StepEntry[]>([]);
  const [toolCalls, setToolCalls] = useState<ToolCallLogItem[]>([]);
  const [eventLogs, setEventLogs] = useState<EventLogItem[]>([]);
  const [pendingInterrupt, setPendingInterrupt] = useState<Interrupt | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [providerMode, setProviderMode] = useState<ProviderMode>("auto");
  const [planMode, setPlanMode] = useState(true);

  const loadProjects = useCallback(async () => {
    setIsLoadingProjects(true);
    try {
      const [projectsRes, sessionsRes] = await Promise.all([
        fetch("/api/projects", { cache: "no-store" }),
        fetch("/api/sessions", { cache: "no-store" }),
      ]);
      if (!projectsRes.ok) throw new Error(`HTTP ${projectsRes.status}`);
      const data = (await projectsRes.json()) as {
        projects: AvailableProject[];
        docker: DockerStatusInfo;
      };
      setProjects(data.projects ?? []);
      setDockerStatus(data.docker ?? null);

      if (sessionsRes.ok) {
        const sData = (await sessionsRes.json()) as {
          sessions?: ActiveSessionSummary[];
        };
        setActiveSessions(sData.sessions ?? []);
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Không thể tải danh sách dự án Base Code.",
      );
    } finally {
      setIsLoadingProjects(false);
    }
  }, []);

  const refreshSessionDetails = useCallback(async (sessionId: string) => {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        session: SandboxSession;
        policy: PolicyManifest;
        files: FileEntry[];
        checkpoints: CheckpointInfo[];
        changedFiles: string[];
        diffText: string;
        logs: string;
        approvalStatus?: ApprovalStatus;
      };
      setSession(data.session);
      setPolicy(data.policy);
      setFiles(data.files ?? []);
      setCheckpoints(data.checkpoints ?? []);
      setChangedFiles(data.changedFiles ?? []);
      setDiffText(data.diffText ?? "");
      setLogs(data.logs ?? "");
      if (data.approvalStatus) setApprovalStatus(data.approvalStatus);
    } catch {
      // Ignore transient poll errors
    }
  }, []);

  const createSession = useCallback(
    async (projectId: string, customerName?: string) => {
      setIsStartingSession(true);
      setErrorBanner(null);
      setLastExport(null);
      setCustomerSubmissionMessage(null);

      try {
        const res = await fetch("/api/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            ...(customerName?.trim() ? { customerName: customerName.trim() } : {}),
          }),
        });
        const data = (await res.json()) as {
          session?: SandboxSession;
          policy?: PolicyManifest;
          files?: FileEntry[];
          checkpoints?: CheckpointInfo[];
          inviteUrl?: string;
          approvalStatus?: ApprovalStatus;
          error?: string;
        };
        if (!res.ok || !data.session || !data.policy) {
          throw new Error(data.error || "Không thể khởi tạo Docker Sandbox.");
        }

        const initialState = makeEmptyAgentState(data.session);
        initialState.checkpoints = (data.checkpoints ?? []).map((c) => ({
          sha: c.sha,
          message: c.message,
          createdAt: c.createdAt,
        }));

        agentRef.current = new HttpAgent({
          url: "/api/agent",
          agentId: "prompt2app-enterprise-studio",
          initialState,
        });

        setSession(data.session);
        setPolicy(data.policy);
        setFiles(data.files ?? []);
        setCheckpoints(data.checkpoints ?? []);
        setChangedFiles([]);
        setDiffText("");
        setLogs("");
        setAuditEntries([]);
        setInviteUrl(data.inviteUrl ?? null);
        setApprovalStatus(data.approvalStatus ?? "editing");
        setAgentState(initialState);
        setPendingInterrupt(null);
        setSteps([]);
        setToolCalls([]);
        setEventLogs([]);
        setPreviewRevision((v) => v + 1);
        setMessages([
          {
            id: `welcome-${data.session.sessionId}`,
            role: "assistant",
            content: `Docker Sandbox đã sẵn sàng tại ${data.session.previewUrl} (nhánh ${data.session.branchName}). Bạn có thể yêu cầu tùy biến giao diện/thương hiệu ở vùng [Mở], hoặc thử yêu cầu đụng vùng [Khóa] như payment-gateway / auth để kiểm chứng PolicyGuard.`,
            createdAt: Date.now(),
          },
        ]);

        void refreshSessionDetails(data.session.sessionId);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : "Khởi tạo phiên thất bại.");
      } finally {
        setIsStartingSession(false);
      }
    },
    [refreshSessionDetails],
  );

  const attachSession = useCallback(
    async (sessionId: string, customerView = false) => {
      setIsStartingSession(true);
      setErrorBanner(null);
      setLastExport(null);

      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
          cache: "no-store",
        });
        const data = (await res.json()) as {
          session?: SandboxSession;
          policy?: PolicyManifest;
          files?: FileEntry[];
          checkpoints?: CheckpointInfo[];
          changedFiles?: string[];
          diffText?: string;
          logs?: string;
          approvalStatus?: ApprovalStatus;
          error?: string;
        };
        if (!res.ok || !data.session || !data.policy) {
          throw new Error(data.error || "Không thể kết nối lại phiên Docker Sandbox.");
        }

        const initialState = makeEmptyAgentState(data.session);
        initialState.changedFiles = data.changedFiles ?? [];
        initialState.checkpoints = (data.checkpoints ?? []).map((c) => ({
          sha: c.sha,
          message: c.message,
          createdAt: c.createdAt,
        }));

        agentRef.current = new HttpAgent({
          url: "/api/agent",
          agentId: "prompt2app-enterprise-studio",
          initialState,
        });

        setSession(data.session);
        setPolicy(data.policy);
        setFiles(data.files ?? []);
        setCheckpoints(data.checkpoints ?? []);
        setChangedFiles(data.changedFiles ?? []);
        setDiffText(data.diffText ?? "");
        setLogs(data.logs ?? "");
        setApprovalStatus(data.approvalStatus ?? "editing");
        setAgentState(initialState);
        setPendingInterrupt(null);
        setSteps([]);
        setToolCalls([]);
        setEventLogs([]);
        setPreviewRevision((v) => v + 1);
        setMessages([
          {
            id: `reattach-${data.session.sessionId}-${Date.now()}`,
            role: "assistant",
            content: customerView
              ? `Xin chào! Môi trường xem trước trực tiếp cho "${data.policy.name}" đã sẵn sàng. Hãy mô tả những thay đổi giao diện bạn mong muốn.`
              : `Đã kết nối lại phiên Docker Sandbox đang chạy tại ${data.session.previewUrl} (nhánh ${data.session.branchName}).`,
            createdAt: Date.now(),
          },
        ]);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : "Kết nối lại phiên thất bại.");
      } finally {
        setIsStartingSession(false);
      }
    },
    [],
  );

  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      try {
        const res = await fetch("/api/auth/me", { cache: "no-store" });
        if (!res.ok) {
          if (active) {
            setAuthChecked(true);
            void loadProjects();
          }
          return;
        }
        const data = (await res.json()) as {
          authenticated?: boolean;
          authEnabled?: boolean;
          actor?: AuthActor | null;
        };
        if (!active) return;

        setAuthEnabled(Boolean(data.authEnabled));
        setActor(data.actor ?? null);
        setAuthChecked(true);

        if (!data.authenticated && data.authEnabled) {
          window.location.href = "/login";
          return;
        }

        if (data.actor?.role === "customer" && data.actor.scopedSessionId) {
          setIsLoadingProjects(false);
          void attachSession(data.actor.scopedSessionId, true);
          return;
        }

        void loadProjects();
      } catch {
        if (active) {
          setAuthChecked(true);
          void loadProjects();
        }
      }
    };
    void bootstrap();
    return () => {
      active = false;
    };
  }, [attachSession, loadProjects]);

  const destroySessionById = useCallback(
    async (sessionId: string) => {
      setIsMutatingSession(true);
      setErrorBanner(null);
      try {
        await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
          method: "DELETE",
        });
        await loadProjects();
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : "Không thể dừng Docker container.");
      } finally {
        setIsMutatingSession(false);
      }
    },
    [loadProjects],
  );

  const destroySession = useCallback(async () => {
    if (!session) return;
    setIsMutatingSession(true);
    setErrorBanner(null);
    try {
      agentRef.current?.abortRun();
      await fetch(`/api/sessions/${encodeURIComponent(session.sessionId)}`, {
        method: "DELETE",
      });
      agentRef.current = null;
      setSession(null);
      setPolicy(null);
      setFiles([]);
      setCheckpoints([]);
      setChangedFiles([]);
      setDiffText("");
      setLogs("");
      setPendingInterrupt(null);
      setMessages([]);
      setSteps([]);
      setToolCalls([]);
      setEventLogs([]);
      setLastExport(null);
      setAgentState(makeEmptyAgentState());
      await loadProjects();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Không thể dừng Docker container.");
    } finally {
      setIsMutatingSession(false);
    }
  }, [loadProjects, session]);

  const rollbackCheckpoint = useCallback(
    async (sha: string) => {
      if (!session || isRunning) return;
      setIsMutatingSession(true);
      setErrorBanner(null);
      try {
        const res = await fetch(
          `/api/sessions/${encodeURIComponent(session.sessionId)}/rollback`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sha }),
          },
        );
        const data = (await res.json()) as {
          checkpoints?: CheckpointInfo[];
          changedFiles?: string[];
          diffText?: string;
          files?: FileEntry[];
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || "Hoàn tác checkpoint thất bại.");
        }
        const nextCheckpoints = data.checkpoints ?? [];
        const nextChangedFiles = data.changedFiles ?? [];
        setCheckpoints(nextCheckpoints);
        setChangedFiles(nextChangedFiles);
        setDiffText(data.diffText ?? "");
        if (data.files) setFiles(data.files);

        // Keep AG-UI HttpAgent shared state synchronized with post-rollback Git history
        const syncedState: EnterpriseAgentState = {
          ...cloneAgentState(agentRef.current?.state ?? agentState, session),
          changedFiles: nextChangedFiles,
          checkpoints: nextCheckpoints.map((c) => ({
            sha: c.sha,
            message: c.message,
            createdAt: c.createdAt,
          })),
          plan: null,
          pendingPrompt: null,
          lastBuildCheck: null,
        };
        agentRef.current?.setState(syncedState);
        setAgentState(syncedState);
        setPendingInterrupt(null);

        setPreviewRevision((v) => v + 1);
        setMessages((prev) => [
          ...prev,
          {
            id: safeRandomId(),
            role: "assistant",
            content: `Đã hoàn tác workspace về Git Checkpoint ${sha.slice(0, 7)}. Live Preview đang tải lại phiên bản tương ứng.`,
            createdAt: Date.now(),
          },
        ]);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : "Hoàn tác thất bại.");
      } finally {
        setIsMutatingSession(false);
      }
    },
    [agentState, isRunning, session],
  );

  const approveAndExport = useCallback(
    async (summary: string, createPr: boolean) => {
      if (!session || isRunning) return null;
      setIsMutatingSession(true);
      setErrorBanner(null);
      try {
        const res = await fetch(
          `/api/sessions/${encodeURIComponent(session.sessionId)}/approve`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ summary, createPr }),
          },
        );
        const data = (await res.json()) as {
          exportResult?: ExportResult;
          approvalStatus?: ApprovalStatus;
          message?: string;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || "Xuất bàn giao thất bại.");
        }
        if (data.approvalStatus) {
          setApprovalStatus(data.approvalStatus);
        }
        if (data.message) {
          setCustomerSubmissionMessage(data.message);
        }
        if (data.exportResult) {
          setLastExport(data.exportResult);
        }
        await refreshSessionDetails(session.sessionId);
        return data.exportResult ?? null;
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : "Xuất bàn giao thất bại.");
        return null;
      } finally {
        setIsMutatingSession(false);
      }
    },
    [isRunning, refreshSessionDetails, session],
  );

  const regenerateInvite = useCallback(async (sessionId: string): Promise<string | null> => {
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/invite`, {
        method: "POST",
      });
      const data = (await res.json()) as { inviteUrl?: string; error?: string };
      if (!res.ok || !data.inviteUrl) {
        throw new Error(data.error || "Không thể tạo liên kết khách hàng.");
      }
      setInviteUrl(data.inviteUrl);
      return data.inviteUrl;
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Không thể tạo liên kết khách hàng.",
      );
      return null;
    }
  }, []);

  const loadAuditLog = useCallback(async (sessionId: string) => {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/audit`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { entries?: AuditEntry[] };
      setAuditEntries(data.entries ?? []);
    } catch {
      // Ignore audit poll errors
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      window.location.href = "/login";
    }
  }, []);

  const readSessionFile = useCallback(
    async (filePath: string) => {
      if (!session) return null;
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(session.sessionId)}?file=${encodeURIComponent(filePath)}`,
        { cache: "no-store" },
      );
      const data = (await res.json()) as {
        path?: string;
        content?: string;
        permission?: string;
        totalLines?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Không thể đọc tệp.");
      }
      return data;
    },
    [session],
  );

  const appendEventLog = useCallback((event: BaseEvent) => {
    setEventLogs((prev) => {
      const next = [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          type: event.type,
          timestamp: typeof event.timestamp === "number" ? event.timestamp : Date.now(),
          payload: event,
        },
      ];
      return next.length > 250 ? next.slice(next.length - 250) : next;
    });
  }, []);

  const createSubscriber = useCallback(
    (activeSession: SandboxSession): AgentSubscriber => ({
      onEvent: ({ event }) => {
        appendEventLog(event);
      },
      onStepStartedEvent: ({ event }) => {
        setSteps((prev) => [
          ...prev,
          {
            id: `${event.stepName}-${Date.now()}`,
            name: event.stepName,
            label: STEP_LABELS[event.stepName] ?? event.stepName,
            status: "running",
            startedAt: Date.now(),
          },
        ]);
      },
      onStepFinishedEvent: ({ event }) => {
        setSteps((prev) =>
          prev.map((step) =>
            step.name === event.stepName && step.status === "running"
              ? { ...step, status: "done", finishedAt: Date.now() }
              : step,
          ),
        );
      },
      onToolCallStartEvent: ({ event }) => {
        setToolCalls((prev) => [
          ...prev,
          {
            id: event.toolCallId,
            toolName: event.toolCallName,
            args: "",
            status: "running",
            timestamp: Date.now(),
          },
        ]);
      },
      onToolCallArgsEvent: ({ event }) => {
        setToolCalls((prev) =>
          prev.map((tc) =>
            tc.id === event.toolCallId ? { ...tc, args: tc.args + event.delta } : tc,
          ),
        );
      },
      onToolCallResultEvent: ({ event }) => {
        const contentText =
          typeof event.content === "string"
            ? event.content
            : JSON.stringify(event.content);
        let status: ToolCallLogItem["status"] = "done";
        try {
          const parsed = JSON.parse(contentText) as { ok?: boolean; errorCode?: string };
          if (parsed.errorCode === "POLICY_DENIED") {
            status = "denied";
          } else if (parsed.ok === false) {
            status = "error";
          }
        } catch {
          status = "done";
        }
        setToolCalls((prev) =>
          prev.map((tc) =>
            tc.id === event.toolCallId
              ? { ...tc, result: contentText, status }
              : tc,
          ),
        );
      },
      onTextMessageStartEvent: ({ event }) => {
        setMessages((prev) => [
          ...prev,
          {
            id: event.messageId,
            role: "assistant",
            content: "",
            createdAt: Date.now(),
          },
        ]);
      },
      onTextMessageContentEvent: ({ event }) => {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === event.messageId ? { ...m, content: m.content + event.delta } : m,
          ),
        );
      },
      onStateChanged: ({ state }) => {
        const next = cloneAgentState(state, activeSession);
        setAgentState(next);
      },
      onRunFinishedEvent: (params) => {
        if (params.outcome === "interrupt") {
          setPendingInterrupt(params.interrupts[0] ?? null);
        } else {
          setPendingInterrupt(null);
          setPreviewRevision((v) => v + 1);
          void refreshSessionDetails(activeSession.sessionId);
        }
      },
      onRunErrorEvent: ({ event }) => {
        setErrorBanner(event.message);
        setSteps((prev) =>
          prev.map((s) => (s.status === "running" ? { ...s, status: "error" } : s)),
        );
      },
      onRunFailed: ({ error }) => {
        if (error.name !== "AbortError") {
          setErrorBanner(error.message || "Lỗi kết nối AG-UI Agent.");
        }
      },
    }),
    [appendEventLog, refreshSessionDetails],
  );

  const sendPrompt = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || !session || !agentRef.current || isRunning || pendingInterrupt) return;

      setErrorBanner(null);
      setSteps([]);
      setToolCalls([]);
      setIsRunning(true);

      try {
        const userMsgId = safeRandomId();
        setMessages((prev) => [
          ...prev,
          { id: userMsgId, role: "user", content: trimmed, createdAt: Date.now() },
        ]);
        agentRef.current.addMessage({ id: userMsgId, role: "user", content: trimmed });

        await agentRef.current.runAgent(
          {
            forwardedProps: {
              sessionId: session.sessionId,
              providerMode,
              planMode,
            },
          },
          createSubscriber(session),
        );
      } catch (err) {
        if (err instanceof Error && err.name !== "AbortError") {
          setErrorBanner(err.message);
        }
      } finally {
        setIsRunning(false);
      }
    },
    [createSubscriber, isRunning, pendingInterrupt, planMode, providerMode, session],
  );

  const approvePlan = useCallback(
    async (notes?: string) => {
      if (!session || !agentRef.current || !pendingInterrupt || isRunning) return;

      setErrorBanner(null);
      setIsRunning(true);
      const interruptId = pendingInterrupt.id;
      setPendingInterrupt(null);

      try {
        await agentRef.current.runAgent(
          {
            resume: [
              {
                interruptId,
                status: "resolved",
                payload: { approved: true, notes: notes?.trim() || undefined },
              },
            ],
            forwardedProps: {
              sessionId: session.sessionId,
              providerMode,
              planMode,
            },
          },
          createSubscriber(session),
        );
      } catch (err) {
        if (err instanceof Error && err.name !== "AbortError") {
          setErrorBanner(err.message);
        }
      } finally {
        setIsRunning(false);
      }
    },
    [createSubscriber, isRunning, pendingInterrupt, planMode, providerMode, session],
  );

  const rejectPlan = useCallback(async () => {
    if (!session || !agentRef.current || !pendingInterrupt || isRunning) return;

    setErrorBanner(null);
    setIsRunning(true);
    const interruptId = pendingInterrupt.id;
    setPendingInterrupt(null);

    try {
      await agentRef.current.runAgent(
        {
          resume: [
            {
              interruptId,
              status: "cancelled",
            },
          ],
          forwardedProps: {
            sessionId: session.sessionId,
            providerMode,
            planMode,
          },
        },
        createSubscriber(session),
      );
    } catch (err) {
      if (err instanceof Error && err.name !== "AbortError") {
        setErrorBanner(err.message);
      }
    } finally {
      setIsRunning(false);
    }
  }, [createSubscriber, isRunning, pendingInterrupt, planMode, providerMode, session]);

  const abortRun = useCallback(() => {
    agentRef.current?.abortRun();
    setIsRunning(false);
    setSteps((prev) =>
      prev.map((s) => (s.status === "running" ? { ...s, status: "error", finishedAt: Date.now() } : s)),
    );
  }, []);

  return {
    actor,
    authEnabled,
    authChecked,
    projects,
    activeSessions,
    dockerStatus,
    isLoadingProjects,
    loadProjects,
    session,
    policy,
    files,
    checkpoints,
    changedFiles,
    diffText,
    logs,
    auditEntries,
    inviteUrl,
    approvalStatus,
    customerSubmissionMessage,
    previewRevision,
    isStartingSession,
    isMutatingSession,
    lastExport,
    agentState,
    messages,
    steps,
    toolCalls,
    eventLogs,
    pendingInterrupt,
    isRunning,
    errorBanner,
    setErrorBanner,
    providerMode,
    setProviderMode,
    planMode,
    setPlanMode,
    createSession,
    attachSession,
    destroySessionById,
    destroySession,
    refreshSessionDetails,
    rollbackCheckpoint,
    approveAndExport,
    regenerateInvite,
    loadAuditLog,
    logout,
    readSessionFile,
    sendPrompt,
    approvePlan,
    rejectPlan,
    abortRun,
    bumpPreview: () => setPreviewRevision((v) => v + 1),
  };
}
