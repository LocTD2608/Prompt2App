"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Box,
  CheckCircle2,
  FolderGit2,
  Link2,
  Lock,
  LogOut,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unlock,
} from "lucide-react";
import type {
  ActiveSessionSummary,
  AvailableProject,
  DockerStatusInfo,
} from "@/hooks/useEnterpriseAgent";
import type { AuthActor } from "@/lib/types";

interface SessionLauncherProps {
  projects: AvailableProject[];
  activeSessions: ActiveSessionSummary[];
  dockerStatus: DockerStatusInfo | null;
  isLoading: boolean;
  isStarting: boolean;
  isMutating: boolean;
  errorBanner: string | null;
  actor?: AuthActor | null;
  authEnabled?: boolean;
  onRefresh: () => void;
  onStartSession: (projectId: string, customerName?: string) => void;
  onAttachSession: (sessionId: string) => void;
  onDestroySession: (sessionId: string) => void;
  onGenerateInvite?: (sessionId: string) => Promise<string | null>;
  onLogout?: () => void;
}

export function SessionLauncher({
  projects,
  activeSessions,
  dockerStatus,
  isLoading,
  isStarting,
  isMutating,
  errorBanner,
  actor,
  authEnabled,
  onRefresh,
  onStartSession,
  onAttachSession,
  onDestroySession,
  onGenerateInvite,
  onLogout,
}: SessionLauncherProps) {
  const [selectedId, setSelectedId] = useState<string>("");
  const [customerName, setCustomerName] = useState<string>("");
  const [copiedSessionId, setCopiedSessionId] = useState<string | null>(null);
  const [generatedInviteUrl, setGeneratedInviteUrl] = useState<string | null>(null);

  const activeProject =
    projects.find((p) => p.projectId === selectedId) ?? projects[0] ?? null;

  const handleCopyInvite = async (sessionId: string) => {
    if (!onGenerateInvite) return;
    const url = await onGenerateInvite(sessionId);
    if (!url) return;
    setGeneratedInviteUrl(url);
    setCopiedSessionId(sessionId);
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(url).catch(() => {});
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <header className="border-b border-slate-800/80 bg-slate-950/90 px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-slate-50">
              Prompt2App Enterprise Studio
            </h1>
            <p className="text-xs text-slate-400">
              AG-UI 1.0 • Docker Sandbox Isolation • Hard PolicyGuard
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {actor && (
            <span className="hidden sm:inline-flex items-center px-2.5 py-1 rounded-md border border-slate-800 bg-slate-900 text-xs text-slate-300">
              {actor.displayName} ({actor.role})
            </span>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
            Kiểm tra lại
          </button>
          {authEnabled && onLogout && (
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800 transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Đăng xuất
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-6 py-10 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider px-2.5 py-1 rounded-full bg-sky-500/10 text-sky-300 border border-sky-500/20">
              <Box className="w-3.5 h-3.5" />
              Enterprise Codebase Customization Sandbox
            </span>
            <h2 className="text-2xl font-bold text-slate-50 mt-3">
              Khởi tạo phiên tùy biến cô lập trong Docker Container
            </h2>
            <p className="text-sm text-slate-400 mt-1 max-w-2xl">
              Studio sẽ nhân bản Base Code gốc sang workspace tạm, khởi chạy container riêng trên
              localhost và áp đặt luật phân quyền cứng <code className="text-emerald-300">prompt2app.policy.json</code>.
              Thư mục mã nguồn gốc của doanh nghiệp tuyệt đối không bị ghi đè.
            </p>
          </div>

          <div
            className={`px-3.5 py-2 rounded-lg border text-xs flex items-center gap-2 shrink-0 ${
              dockerStatus?.available
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                : "bg-amber-500/10 border-amber-500/30 text-amber-300"
            }`}
          >
            {dockerStatus?.available ? (
              <>
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  Docker sẵn sàng (v{dockerStatus.version} • {dockerStatus.osType})
                </span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Docker Engine chưa chạy</span>
              </>
            )}
          </div>
        </div>

        {dockerStatus && !dockerStatus.available && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-200 leading-relaxed">
            <strong>Cảnh báo môi trường Docker:</strong> {dockerStatus.error}
          </div>
        )}

        {errorBanner && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200 whitespace-pre-wrap">
            {errorBanner}
          </div>
        )}

        {activeSessions.length > 0 && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/15 p-4 space-y-2.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
              Phiên Docker Sandbox đang chạy ({activeSessions.length})
            </div>
            <div className="space-y-2">
              {activeSessions.map(({ session: s, policy: p, customerName: cName, approvalStatus }) => (
                <div
                  key={s.sessionId}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/80 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-100 truncate flex items-center gap-2">
                      <span>
                        {p.name}{" "}
                        <span className="font-mono text-emerald-300 font-normal">
                          ({s.branchName})
                        </span>
                      </span>
                      {cName && (
                        <span className="text-[10px] px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 font-normal">
                          Khách: {cName}
                        </span>
                      )}
                      {approvalStatus === "customer_approved" && (
                        <span className="text-[10px] px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-semibold">
                          Khách đã gửi duyệt
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 truncate">
                      {s.previewUrl} • {s.containerName}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {onGenerateInvite && (
                      <button
                        type="button"
                        disabled={isStarting || isMutating}
                        onClick={() => void handleCopyInvite(s.sessionId)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 transition cursor-pointer disabled:opacity-50"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        {copiedSessionId === s.sessionId ? "Đã tạo link" : "Link Khách"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isStarting || isMutating}
                      onClick={() => onAttachSession(s.sessionId)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold transition cursor-pointer disabled:opacity-50"
                    >
                      Tiếp tục phiên
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={isStarting || isMutating}
                      onClick={() => onDestroySession(s.sessionId)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 transition cursor-pointer disabled:opacity-50"
                      title="Dừng & xóa container"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {generatedInviteUrl && (
              <div className="rounded-lg border border-sky-500/30 bg-sky-950/30 px-3 py-2 text-xs text-sky-200 flex items-center justify-between gap-2">
                <span className="truncate font-mono">Invite Link: {generatedInviteUrl}</span>
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Dự án Base Code khả dụng ({projects.length})
            </h3>
            {isLoading ? (
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-6 text-sm text-slate-400">
                Đang đọc cấu hình dự án và Policy Manifest...
              </div>
            ) : projects.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-6 text-sm text-slate-400">
                Không tìm thấy dự án nào có tệp <code>prompt2app.policy.json</code>. Hãy cấu hình{" "}
                <code>BASE_REPO_PATH</code> trong <code>.env.local</code>.
              </div>
            ) : (
              projects.map((project) => {
                const isSelected = activeProject?.projectId === project.projectId;
                return (
                  <button
                    key={project.projectId}
                    type="button"
                    onClick={() => setSelectedId(project.projectId)}
                    className={`w-full text-left rounded-xl border p-4 transition cursor-pointer ${
                      isSelected
                        ? "border-emerald-500/60 bg-slate-900 shadow-lg shadow-emerald-950/20"
                        : "border-slate-800 bg-slate-900/50 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <FolderGit2 className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span className="font-semibold text-sm text-slate-100">
                          {project.name}
                        </span>
                      </div>
                      {project.isSample && (
                        <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/25">
                          Local Sample
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-400 mt-1.5 font-mono">
                      {project.projectId}
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-300">
                      <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700">
                        Port {project.policy.runtime.containerPort}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                        {project.policy.permissions.editableGlobs.length} vùng Mở
                      </span>
                      <span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/20">
                        {project.policy.permissions.lockedGlobs.length} vùng Khóa
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className="lg:col-span-7">
            {activeProject && (
              <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-5">
                <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-4">
                  <div>
                    <div className="text-xs text-slate-400 uppercase tracking-wider font-semibold">
                      Policy Manifest v{activeProject.policy.version}
                    </div>
                    <h3 className="text-lg font-bold text-slate-50 mt-0.5">
                      {activeProject.name}
                    </h3>
                  </div>
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                    <input
                      type="text"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Tên khách hàng (tùy chọn)"
                      className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => onStartSession(activeProject.projectId, customerName)}
                      disabled={isStarting || dockerStatus?.available === false}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                    >
                      <Play className="w-4 h-4" />
                      {isStarting ? "Đang dựng Container..." : "Khởi tạo Docker Sandbox"}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="rounded-lg border border-emerald-500/25 bg-emerald-950/20 p-3.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300 mb-2">
                      <Unlock className="w-3.5 h-3.5" />
                      Vùng Mở (editableGlobs)
                    </div>
                    <ul className="space-y-1 text-xs font-mono text-emerald-200/90">
                      {activeProject.policy.permissions.editableGlobs.map((g) => (
                        <li key={g} className="truncate">
                          + {g}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="rounded-lg border border-amber-500/25 bg-amber-950/20 p-3.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300 mb-2">
                      <Lock className="w-3.5 h-3.5" />
                      Vùng Khóa cứng (lockedGlobs)
                    </div>
                    <ul className="space-y-1 text-xs font-mono text-amber-200/90 max-h-36 overflow-y-auto">
                      {activeProject.policy.permissions.lockedGlobs.map((g) => (
                        <li key={g} className="truncate">
                          - {g}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3.5 text-xs space-y-1.5 text-slate-300">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">Build Check Command:</span>
                    <code className="text-sky-300 font-mono">
                      {activeProject.policy.runtime.buildCheckCommand}
                    </code>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">Dev Server Command:</span>
                    <code className="text-slate-200 font-mono">
                      {activeProject.policy.runtime.devCommand}
                    </code>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">Git Branch Prefix:</span>
                    <code className="text-emerald-300 font-mono">
                      {activeProject.policy.git.branchPrefix}&lt;session-id&gt;
                    </code>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
