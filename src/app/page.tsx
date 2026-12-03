"use client";

import React, { useState } from "react";
import {
  Activity,
  GitBranch,
  Link2,
  LogOut,
  Power,
  ShieldCheck,
} from "lucide-react";
import { ChatPanel } from "@/components/ChatPanel";
import { EventInspectorDrawer } from "@/components/EventInspectorDrawer";
import { PermissionExplorer } from "@/components/PermissionExplorer";
import { SandboxPreviewPanel } from "@/components/SandboxPreviewPanel";
import { SessionLauncher } from "@/components/SessionLauncher";
import { useEnterpriseAgent } from "@/hooks/useEnterpriseAgent";
import type { ProviderMode } from "@/lib/types";

export default function EnterpriseStudioPage() {
  const studio = useEnterpriseAgent();
  const [eventsOpen, setEventsOpen] = useState(false);
  const [inviteCopied, setInviteCopied] = useState(false);

  const isCustomer = studio.actor?.role === "customer";

  if (!studio.session) {
    if (isCustomer) {
      return (
        <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900/80 p-6 space-y-3 text-center">
            <ShieldCheck className="w-8 h-8 text-emerald-400 mx-auto" />
            <h1 className="text-base font-semibold text-slate-50">
              Prompt2App Enterprise Studio
            </h1>
            {studio.errorBanner ? (
              <p className="text-xs text-rose-300">{studio.errorBanner}</p>
            ) : (
              <p className="text-xs text-slate-400">
                Đang kết nối tới phiên tùy biến dành riêng cho bạn...
              </p>
            )}
          </div>
        </div>
      );
    }

    return (
      <SessionLauncher
        projects={studio.projects}
        activeSessions={studio.activeSessions}
        dockerStatus={studio.dockerStatus}
        isLoading={studio.isLoadingProjects}
        isStarting={studio.isStartingSession}
        isMutating={studio.isMutatingSession}
        errorBanner={studio.errorBanner}
        actor={studio.actor}
        authEnabled={studio.authEnabled}
        onRefresh={() => void studio.loadProjects()}
        onStartSession={(projectId, customerName) =>
          void studio.createSession(projectId, customerName)
        }
        onAttachSession={(sessionId) => void studio.attachSession(sessionId)}
        onDestroySession={(sessionId) => void studio.destroySessionById(sessionId)}
        onGenerateInvite={(sessionId) => studio.regenerateInvite(sessionId)}
        onLogout={() => void studio.logout()}
      />
    );
  }

  if (isCustomer) {
    return (
      <div className="h-screen w-screen overflow-hidden flex flex-col bg-slate-950 text-slate-100">
        <header className="h-12 shrink-0 border-b border-slate-800 bg-slate-950 px-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex items-center gap-2 shrink-0">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span className="text-sm font-semibold text-slate-50">
                Prompt2App Studio
              </span>
            </div>
            <span className="text-slate-700">/</span>
            <span className="text-xs font-medium text-slate-300 truncate">
              {studio.policy?.name ?? "Không gian tùy biến"}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs text-slate-300 px-2.5 py-1 rounded border border-slate-800 bg-slate-900">
              {studio.actor?.displayName ?? "Khách hàng"}
            </span>
            {studio.approvalStatus === "customer_approved" && (
              <span className="text-[11px] px-2.5 py-1 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-medium">
                Đã gửi duyệt
              </span>
            )}
            {studio.authEnabled && (
              <button
                type="button"
                onClick={() => void studio.logout()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-300 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Thoát
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12">
          <div className="lg:col-span-5 min-h-0 overflow-hidden">
            <ChatPanel
              messages={studio.messages}
              steps={studio.steps}
              toolCalls={studio.toolCalls}
              plan={studio.agentState.plan}
              pendingInterrupt={studio.pendingInterrupt}
              isRunning={studio.isRunning}
              errorBanner={studio.errorBanner}
              customerMode={true}
              onSendPrompt={(text) => void studio.sendPrompt(text)}
              onApprovePlan={(notes) => void studio.approvePlan(notes)}
              onRejectPlan={() => void studio.rejectPlan()}
              onAbort={studio.abortRun}
            />
          </div>

          <div className="lg:col-span-7 min-h-0 overflow-hidden">
            <SandboxPreviewPanel
              session={studio.session}
              previewRevision={studio.previewRevision}
              changedFiles={[]}
              diffText=""
              logs=""
              lastBuildCheck={studio.agentState.lastBuildCheck}
              lastExport={null}
              isBusy={studio.isRunning || studio.isMutatingSession}
              customerMode={true}
              checkpoints={studio.checkpoints}
              approvalStatus={studio.approvalStatus}
              customerSubmissionMessage={studio.customerSubmissionMessage}
              onRollback={(sha) => void studio.rollbackCheckpoint(sha)}
              onReloadPreview={studio.bumpPreview}
              onRefreshSession={() =>
                studio.session && void studio.refreshSessionDetails(studio.session.sessionId)
              }
              onApproveExport={(summary, createPr) =>
                studio.approveAndExport(summary, createPr)
              }
            />
          </div>
        </main>
      </div>
    );
  }

  const handleCopyCurrentInvite = async () => {
    if (!studio.session) return;
    const url =
      studio.inviteUrl ?? (await studio.regenerateInvite(studio.session.sessionId));
    if (!url) return;
    setInviteCopied(true);
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(url).catch(() => {});
    }
  };

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-slate-950 text-slate-100">
      {/* Top Studio Bar */}
      <header className="h-12 shrink-0 border-b border-slate-800 bg-slate-950 px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span className="text-sm font-semibold text-slate-50">
              Prompt2App Enterprise
            </span>
          </div>
          <span className="text-slate-700">/</span>
          <span className="text-xs font-medium text-slate-300 truncate">
            {studio.policy?.name ?? studio.session.projectId}
          </span>
          <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-[11px] font-mono text-emerald-300 shrink-0">
            <GitBranch className="w-3 h-3" />
            {studio.session.branchName}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleCopyCurrentInvite()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-xs text-sky-300 cursor-pointer"
            title={studio.inviteUrl ?? "Tạo & sao chép liên kết cho khách hàng"}
          >
            <Link2 className="w-3.5 h-3.5" />
            {inviteCopied ? "Đã chép Link Khách" : "Link Khách"}
          </button>

          <label className="hidden sm:inline-flex items-center gap-1.5 text-xs text-slate-300 px-2 py-1 rounded border border-slate-800 bg-slate-900 cursor-pointer">
            <input
              type="checkbox"
              checked={studio.planMode}
              onChange={(e) => studio.setPlanMode(e.target.checked)}
              disabled={studio.isRunning}
            />
            Plan Mode
          </label>

          <select
            value={studio.providerMode}
            onChange={(e) => studio.setProviderMode(e.target.value as ProviderMode)}
            disabled={studio.isRunning}
            aria-label="LLM Provider"
            className="text-xs bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-slate-200 focus:outline-none focus:border-emerald-500"
          >
            <option value="auto">Provider: Auto</option>
            <option value="mock">Mock (Local)</option>
            <option value="openai">OpenAI / vLLM</option>
            <option value="gemini">Gemini</option>
          </select>

          <button
            type="button"
            onClick={() => setEventsOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-sky-300 cursor-pointer"
          >
            <Activity className="w-3.5 h-3.5" />
            AG-UI ({studio.eventLogs.length})
          </button>

          <button
            type="button"
            disabled={studio.isMutatingSession}
            onClick={() => void studio.destroySession()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-xs text-rose-300 cursor-pointer disabled:opacity-50"
          >
            <Power className="w-3.5 h-3.5" />
            Đóng Sandbox
          </button>

          {studio.authEnabled && (
            <button
              type="button"
              onClick={() => void studio.logout()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-300 cursor-pointer"
              title="Đăng xuất"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </header>

      {/* 3-Pane Studio Workspace: Explorer | Chat | Preview */}
      <main className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12">
        <div className="lg:col-span-3 min-h-0 overflow-hidden">
          <PermissionExplorer
            files={studio.files}
            changedFiles={studio.changedFiles}
            checkpoints={studio.checkpoints}
            isBusy={studio.isRunning || studio.isMutatingSession}
            onRollback={(sha) => void studio.rollbackCheckpoint(sha)}
            onReadFile={(path) => studio.readSessionFile(path)}
          />
        </div>

        <div className="lg:col-span-4 min-h-0 overflow-hidden">
          <ChatPanel
            messages={studio.messages}
            steps={studio.steps}
            toolCalls={studio.toolCalls}
            plan={studio.agentState.plan}
            pendingInterrupt={studio.pendingInterrupt}
            isRunning={studio.isRunning}
            errorBanner={studio.errorBanner}
            onSendPrompt={(text) => void studio.sendPrompt(text)}
            onApprovePlan={(notes) => void studio.approvePlan(notes)}
            onRejectPlan={() => void studio.rejectPlan()}
            onAbort={studio.abortRun}
          />
        </div>

        <div className="lg:col-span-5 min-h-0 overflow-hidden">
          <SandboxPreviewPanel
            session={studio.session}
            previewRevision={studio.previewRevision}
            changedFiles={studio.changedFiles}
            diffText={studio.diffText}
            logs={studio.logs}
            lastBuildCheck={studio.agentState.lastBuildCheck}
            lastExport={studio.lastExport}
            isBusy={studio.isRunning || studio.isMutatingSession}
            auditEntries={studio.auditEntries}
            approvalStatus={studio.approvalStatus}
            onRefreshAudit={() =>
              studio.session && void studio.loadAuditLog(studio.session.sessionId)
            }
            onReloadPreview={studio.bumpPreview}
            onRefreshSession={() =>
              studio.session && void studio.refreshSessionDetails(studio.session.sessionId)
            }
            onApproveExport={(summary, createPr) =>
              studio.approveAndExport(summary, createPr)
            }
          />
        </div>
      </main>

      <EventInspectorDrawer
        open={eventsOpen}
        events={studio.eventLogs}
        onClose={() => setEventsOpen(false)}
      />
    </div>
  );
}
