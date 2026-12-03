"use client";

import React, { useMemo, useState } from "react";
import {
  FileCode2,
  Folder,
  GitCommitHorizontal,
  Lock,
  RotateCcw,
  Search,
  Unlock,
  X,
} from "lucide-react";
import type { CheckpointInfo, FileEntry } from "@/lib/types";

interface PermissionExplorerProps {
  files: FileEntry[];
  changedFiles: string[];
  checkpoints: CheckpointInfo[];
  isBusy: boolean;
  onRollback: (sha: string) => void;
  onReadFile: (
    path: string,
  ) => Promise<{ path?: string; content?: string; permission?: string } | null>;
}

export function PermissionExplorer({
  files,
  changedFiles,
  checkpoints,
  isBusy,
  onRollback,
  onReadFile,
}: PermissionExplorerProps) {
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"ALL" | "EDITABLE" | "LOCKED">("ALL");
  const [activeTab, setActiveTab] = useState<"files" | "checkpoints">("files");
  const [inspectedFile, setInspectedFile] = useState<{
    path: string;
    content: string;
    permission: string;
  } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const changedSet = useMemo(() => new Set(changedFiles), [changedFiles]);

  const filteredFiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    return files.filter((entry) => {
      if (filterMode !== "ALL" && entry.permission !== filterMode) return false;
      if (q && !entry.path.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [files, filterMode, query]);

  const handleOpenFile = async (entry: FileEntry) => {
    if (entry.type !== "file") return;
    setFileError(null);
    try {
      const data = await onReadFile(entry.path);
      if (data?.content !== undefined) {
        setInspectedFile({
          path: entry.path,
          content: data.content,
          permission: data.permission ?? entry.permission,
        });
      }
    } catch (err) {
      setFileError(err instanceof Error ? err.message : "Không thể đọc tệp.");
    }
  };

  return (
    <aside className="h-full flex flex-col border-r border-slate-800 bg-slate-950/90 select-none">
      <div className="flex border-b border-slate-800 text-xs font-semibold">
        <button
          type="button"
          onClick={() => setActiveTab("files")}
          className={`flex-1 py-2.5 px-3 text-center transition cursor-pointer ${
            activeTab === "files"
              ? "text-emerald-300 border-b-2 border-emerald-400 bg-slate-900/60"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          Phân quyền tệp ({files.filter((f) => f.type === "file").length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("checkpoints")}
          className={`flex-1 py-2.5 px-3 text-center transition cursor-pointer ${
            activeTab === "checkpoints"
              ? "text-sky-300 border-b-2 border-sky-400 bg-slate-900/60"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          Checkpoints ({checkpoints.length})
        </button>
      </div>

      {activeTab === "files" ? (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="p-2.5 border-b border-slate-800 space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Lọc đường dẫn tệp..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-md bg-slate-900 border border-slate-800 text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/60"
              />
            </div>

            <div className="flex gap-1 text-[11px]">
              {(["ALL", "EDITABLE", "LOCKED"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setFilterMode(mode)}
                  className={`flex-1 py-1 rounded border transition cursor-pointer ${
                    filterMode === mode
                      ? mode === "EDITABLE"
                        ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                        : mode === "LOCKED"
                          ? "bg-amber-500/15 border-amber-500/40 text-amber-300"
                          : "bg-slate-800 border-slate-600 text-slate-100"
                      : "bg-slate-900/50 border-slate-800 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {mode === "ALL" ? "Tất cả" : mode === "EDITABLE" ? "Mở" : "Khóa"}
                </button>
              ))}
            </div>
          </div>

          {fileError && (
            <div className="mx-2.5 mt-2 px-2.5 py-1.5 rounded bg-rose-950/60 border border-rose-500/30 text-[11px] text-rose-200">
              {fileError}
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
            {filteredFiles.map((entry) => {
              const depth = entry.path.split("/").length - 1;
              const name = entry.path.split("/").pop() ?? entry.path;
              const isModified = changedSet.has(entry.path);

              return (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => void handleOpenFile(entry)}
                  style={{ paddingLeft: `${8 + depth * 12}px` }}
                  className={`w-full flex items-center justify-between gap-1.5 pr-2 py-1 rounded text-left text-xs transition ${
                    entry.type === "file"
                      ? "hover:bg-slate-800/80 cursor-pointer"
                      : "text-slate-400 cursor-default"
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {entry.type === "dir" ? (
                      <Folder className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    ) : (
                      <FileCode2
                        className={`w-3.5 h-3.5 shrink-0 ${
                          entry.permission === "EDITABLE"
                            ? "text-emerald-400"
                            : "text-amber-400/80"
                        }`}
                      />
                    )}
                    <span
                      className={`truncate ${
                        isModified ? "text-sky-300 font-semibold" : "text-slate-200"
                      }`}
                      title={entry.path}
                    >
                      {name}
                    </span>
                    {isModified && (
                      <span className="text-[10px] font-bold text-sky-400">M</span>
                    )}
                  </div>

                  {entry.type === "file" && (
                    <span
                      className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                        entry.permission === "EDITABLE"
                          ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                          : "bg-amber-500/10 text-amber-300 border border-amber-500/25"
                      }`}
                    >
                      {entry.permission === "EDITABLE" ? (
                        <>
                          <Unlock className="w-2.5 h-2.5" />
                          Mở
                        </>
                      ) : (
                        <>
                          <Lock className="w-2.5 h-2.5" />
                          Khóa
                        </>
                      )}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
          {checkpoints.length === 0 ? (
            <p className="text-xs text-slate-500 p-2">Chưa có Git Checkpoint nào.</p>
          ) : (
            checkpoints.map((cp, index) => (
              <div
                key={cp.sha}
                className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-mono text-sky-300">
                    <GitCommitHorizontal className="w-3.5 h-3.5 shrink-0" />
                    <span>{cp.sha.slice(0, 7)}</span>
                    {index === 0 && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-sans font-semibold">
                        HEAD
                      </span>
                    )}
                  </div>
                  {index > 0 && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onRollback(cp.sha)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-slate-800 hover:bg-amber-500/20 text-amber-300 border border-slate-700 hover:border-amber-500/40 transition cursor-pointer disabled:opacity-40"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Hoàn tác
                    </button>
                  )}
                </div>
                <p className="text-xs text-slate-200 leading-snug break-words">{cp.message}</p>
                {cp.changedFiles.length > 0 && (
                  <div className="text-[10px] text-slate-400 font-mono truncate">
                    {cp.changedFiles.join(", ")}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {inspectedFile && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl max-h-[82vh] rounded-xl border border-slate-700 bg-slate-950 flex flex-col overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 min-w-0">
                <code className="text-xs text-slate-100 truncate">{inspectedFile.path}</code>
                <span
                  className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                    inspectedFile.permission === "EDITABLE"
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-amber-500/15 text-amber-300"
                  }`}
                >
                  {inspectedFile.permission}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setInspectedFile(null)}
                className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <pre className="flex-1 overflow-auto p-4 text-xs font-mono text-slate-200 leading-relaxed select-text">
              {inspectedFile.content}
            </pre>
          </div>
        </div>
      )}
    </aside>
  );
}
