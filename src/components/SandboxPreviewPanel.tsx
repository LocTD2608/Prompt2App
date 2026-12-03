"use client";

import React, { useState } from "react";
import {
  CheckCircle2,
  ClipboardList,
  Download,
  ExternalLink,
  FileDiff,
  GitBranch,
  Globe,
  RefreshCw,
  Rocket,
  RotateCcw,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import type {
  ApprovalStatus,
  AuditEntry,
  BuildCheckStatus,
  CheckpointInfo,
  ExportResult,
  SandboxSession,
} from "@/lib/types";

interface SandboxPreviewPanelProps {
  session: SandboxSession;
  previewRevision: number;
  changedFiles: string[];
  diffText: string;
  logs: string;
  lastBuildCheck: BuildCheckStatus | null;
  lastExport: ExportResult | null;
  isBusy: boolean;
  customerMode?: boolean;
  checkpoints?: CheckpointInfo[];
  auditEntries?: AuditEntry[];
  approvalStatus?: ApprovalStatus;
  customerSubmissionMessage?: string | null;
  onRollback?: (sha: string) => void;
  onRefreshAudit?: () => void;
  onReloadPreview: () => void;
  onRefreshSession: () => void;
  onApproveExport: (summary: string, createPr: boolean) => Promise<ExportResult | null>;
}

function formatUtcTime(ts: number): string {
  if (!Number.isFinite(ts)) return "--:--:--";
  return `${new Date(ts).toISOString().slice(11, 19)} UTC`;
}

export function SandboxPreviewPanel({
  session,
  previewRevision,
  changedFiles,
  diffText,
  logs,
  lastBuildCheck,
  lastExport,
  isBusy,
  customerMode = false,
  checkpoints = [],
  auditEntries = [],
  approvalStatus = "editing",
  customerSubmissionMessage = null,
  onRollback,
  onRefreshAudit,
  onReloadPreview,
  onRefreshSession,
  onApproveExport,
}: SandboxPreviewPanelProps) {
  const [tab, setTab] = useState<"preview" | "diff" | "logs" | "audit">("preview");
  const [showApproveModal, setShowApproveModal] = useState(false);
  const [summaryText, setSummaryText] = useState(
    "Khách hàng xác nhận duyệt chốt bản tùy biến trên Docker Sandbox.",
  );
  const [createPr, setCreatePr] = useState(false);

  const iframeSrc = `${session.previewUrl}?rev=${previewRevision}`;
  const effectiveTab = customerMode ? "preview" : tab;

  return (
    <section className="h-full flex flex-col bg-slate-950 min-w-0">
      <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTab("preview")}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition cursor-pointer ${
              effectiveTab === "preview"
                ? "bg-slate-800 text-slate-100"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            Live Preview
          </button>
          {!customerMode && (
            <>
              <button
                type="button"
                onClick={() => {
                  setTab("diff");
                  onRefreshSession();
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition cursor-pointer ${
                  effectiveTab === "diff"
                    ? "bg-slate-800 text-slate-100"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <FileDiff className="w-3.5 h-3.5" />
                Git Diff ({changedFiles.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab("logs");
                  onRefreshSession();
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition cursor-pointer ${
                  effectiveTab === "logs"
                    ? "bg-slate-800 text-slate-100"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Terminal className="w-3.5 h-3.5" />
                Container Logs
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab("audit");
                  onRefreshAudit?.();
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition cursor-pointer ${
                  effectiveTab === "audit"
                    ? "bg-slate-800 text-slate-100"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <ClipboardList className="w-3.5 h-3.5" />
                Audit Log ({auditEntries.length})
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          {lastBuildCheck && (
            <span
              className={`hidden xl:inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold ${
                lastBuildCheck.ok
                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                  : "bg-rose-500/15 text-rose-300 border border-rose-500/30"
              }`}
            >
              {lastBuildCheck.ok ? (
                <CheckCircle2 className="w-3.5 h-3.5" />
              ) : (
                <XCircle className="w-3.5 h-3.5" />
              )}
              {lastBuildCheck.ok ? "Build OK" : "Build Fail"}
            </span>
          )}

          <button
            type="button"
            onClick={() => setShowApproveModal(true)}
            disabled={isBusy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition cursor-pointer disabled:opacity-50"
          >
            <Rocket className="w-3.5 h-3.5" />
            {customerMode ? "Xác nhận & Gửi duyệt" : "Duyệt chốt & Bàn giao"}
          </button>
        </div>
      </div>

      {/* Sub-bar for Preview URL */}
      {effectiveTab === "preview" && (
        <div className="px-3 py-1.5 border-b border-slate-800/80 bg-slate-900/50 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
            <code className="text-slate-300 font-mono truncate">{session.previewUrl}</code>
            {!customerMode && session.containerName && (
              <span className="text-[11px] text-slate-500 hidden sm:inline">
                ({session.containerName})
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {customerMode && checkpoints.length > 1 && onRollback && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onRollback(checkpoints[1].sha)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[11px] text-slate-300 cursor-pointer disabled:opacity-50"
                title="Quay lại phiên bản trước"
              >
                <RotateCcw className="w-3 h-3" />
                Hoàn tác bước trước
              </button>
            )}
            <button
              type="button"
              onClick={onReloadPreview}
              className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100 cursor-pointer"
              title="Tải lại Preview"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <a
              href={session.previewUrl}
              target="_blank"
              rel="noreferrer"
              className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100"
              title="Mở trong tab mới"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0 relative">
        {effectiveTab === "preview" && (
          <iframe
            key={iframeSrc}
            src={iframeSrc}
            title="Docker Sandbox Live Preview"
            className="w-full h-full border-0 bg-slate-950"
          />
        )}

        {!customerMode && effectiveTab === "diff" && (
          <div className="h-full overflow-auto p-4 font-mono text-xs">
            {diffText.trim().length === 0 ? (
              <p className="text-slate-500">
                Chưa có thay đổi nào so với bản Base Snapshot gốc.
              </p>
            ) : (
              <div className="space-y-0.5">
                {diffText.split("\n").map((line, i) => (
                  <div
                    key={i}
                    className={`px-2 whitespace-pre-wrap break-all ${
                      line.startsWith("+") && !line.startsWith("+++")
                        ? "bg-emerald-500/15 text-emerald-200"
                        : line.startsWith("-") && !line.startsWith("---")
                          ? "bg-rose-500/15 text-rose-200"
                          : line.startsWith("@@")
                            ? "text-sky-300 bg-sky-500/10"
                            : "text-slate-300"
                    }`}
                  >
                    {line || " "}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {!customerMode && effectiveTab === "logs" && (
          <div className="h-full flex flex-col">
            <div className="px-3 py-1.5 border-b border-slate-800 flex justify-between items-center text-xs text-slate-400">
              <span>docker logs --tail 100 {session.containerName}</span>
              <button
                type="button"
                onClick={onRefreshSession}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Làm mới
              </button>
            </div>
            <pre className="flex-1 overflow-auto p-4 font-mono text-[11px] text-slate-300 leading-relaxed whitespace-pre-wrap">
              {logs || "Chưa có log từ container."}
            </pre>
          </div>
        )}

        {!customerMode && effectiveTab === "audit" && (
          <div className="h-full flex flex-col">
            <div className="px-3 py-1.5 border-b border-slate-800 flex justify-between items-center text-xs text-slate-400">
              <span>Nhật ký kiểm toán phiên ({auditEntries.length} sự kiện)</span>
              <div className="flex items-center gap-2">
                <a
                  href={`/api/sessions/${encodeURIComponent(session.sessionId)}/audit?download=1`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 text-sky-300 hover:bg-slate-700"
                >
                  <Download className="w-3 h-3" />
                  Tải .jsonl
                </a>
                <button
                  type="button"
                  onClick={() => onRefreshAudit?.()}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  Làm mới
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-3 space-y-2 text-xs">
              {auditEntries.length === 0 ? (
                <p className="text-slate-500">Chưa có sự kiện kiểm toán nào.</p>
              ) : (
                auditEntries.map((entry, idx) => (
                  <div
                    key={`${entry.timestamp}-${entry.action}-${idx}`}
                    className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-emerald-300">
                        {entry.action}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {entry.actorRole}:{entry.actorId} • {formatUtcTime(entry.timestamp)}
                      </span>
                    </div>
                    <div className="text-slate-200">{entry.summary}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Approve & Handover Modal */}
      {showApproveModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-xl border border-slate-700 bg-slate-950 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <GitBranch className="w-4 h-4 text-emerald-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  {customerMode
                    ? "Xác nhận & Gửi duyệt bản tùy biến"
                    : "Duyệt chốt & Xuất bàn giao cho đội Dev"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowApproveModal(false)}
                className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              {!customerMode && (
                <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 space-y-1">
                  <div className="text-slate-400">
                    Nhánh Git bàn giao:{" "}
                    <code className="text-emerald-300 font-mono">{session.branchName}</code>
                  </div>
                  <div className="text-slate-400">
                    Số tệp đã thay đổi:{" "}
                    <strong className="text-slate-100">{changedFiles.length}</strong>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-slate-300 font-medium mb-1">
                  {customerMode
                    ? "Ghi chú xác nhận gửi đội ngũ kỹ thuật"
                    : "Tóm tắt bàn giao cho kỹ sư doanh nghiệp"}
                </label>
                <textarea
                  rows={3}
                  value={summaryText}
                  onChange={(e) => setSummaryText(e.target.value)}
                  className="w-full rounded-lg bg-slate-900 border border-slate-700 p-2.5 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>

              {!customerMode && (
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createPr}
                    onChange={(e) => setCreatePr(e.target.checked)}
                    className="rounded border-slate-700"
                  />
                  Tự động tạo Pull Request trên GitHub (nếu đã cấu hình GITHUB_TOKEN & GITHUB_REPO)
                </label>
              )}
            </div>

            {customerMode && (customerSubmissionMessage || approvalStatus === "customer_approved") && (
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3 text-xs text-emerald-100">
                {customerSubmissionMessage ||
                  "Đã gửi yêu cầu duyệt bản tùy biến tới đội ngũ kỹ sư doanh nghiệp."}
              </div>
            )}

            {!customerMode && lastExport && (
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3 text-xs space-y-1.5 text-emerald-100">
                <div className="font-semibold text-emerald-300">
                  Đã xuất bàn giao thành công!
                </div>
                <div>
                  Branch: <code className="font-mono">{lastExport.branchName}</code> • Commit:{" "}
                  <code className="font-mono">{lastExport.commitSha.slice(0, 7)}</code>
                </div>
                <div className="break-all">
                  Patch file: <code className="font-mono">{lastExport.patchFilePath}</code>
                </div>
                {lastExport.pullRequestUrl && (
                  <div>
                    PR:{" "}
                    <a
                      href={lastExport.pullRequestUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="underline text-sky-300"
                    >
                      {lastExport.pullRequestUrl}
                    </a>
                  </div>
                )}
                {lastExport.prWarning && (
                  <div className="text-amber-300">{lastExport.prWarning}</div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowApproveModal(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-700 bg-slate-900 text-slate-300 text-xs cursor-pointer"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onApproveExport(summaryText, customerMode ? false : createPr)}
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer disabled:opacity-50"
              >
                {isBusy
                  ? "Đang xử lý..."
                  : customerMode
                    ? "Xác nhận gửi duyệt"
                    : "Xác nhận duyệt chốt & Xuất Patch"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
