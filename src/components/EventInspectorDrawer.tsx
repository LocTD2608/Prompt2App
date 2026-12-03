"use client";

import React, { useState, useSyncExternalStore } from "react";
import { Activity, ChevronDown, ChevronRight, X } from "lucide-react";
import type { EventLogItem } from "@/lib/types";

const emptySubscribe = () => () => {};

function formatEventTimestamp(timestamp: number, isClient: boolean): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "--:--:--";
  }
  if (!isClient) {
    const hh = String(date.getUTCHours()).padStart(2, "0");
    const mm = String(date.getUTCMinutes()).padStart(2, "0");
    const ss = String(date.getUTCSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss} UTC`;
  }
  return date.toLocaleTimeString();
}

interface EventInspectorDrawerProps {
  open: boolean;
  events: EventLogItem[];
  onClose: () => void;
}

export function EventInspectorDrawer({
  open,
  events,
  onClose,
}: EventInspectorDrawerProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60">
      <div className="w-full max-w-xl h-full bg-slate-950 border-l border-slate-800 flex flex-col shadow-2xl">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              AG-UI 1.0 Event Stream ({events.length})
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
          {events.length === 0 ? (
            <p className="text-xs text-slate-500 p-3">
              Chưa có sự kiện AG-UI nào. Hãy gửi yêu cầu tùy biến để xem luồng SSE theo thời gian thực.
            </p>
          ) : (
            [...events].reverse().map((ev) => {
              const isExpanded = expandedId === ev.id;
              return (
                <div
                  key={ev.id}
                  className="rounded-lg border border-slate-800 bg-slate-900/60 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : ev.id)}
                    className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-slate-800/60 cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                      <span className="text-xs font-mono font-semibold text-sky-300 truncate">
                        {ev.type}
                      </span>
                    </div>
                    <span
                      suppressHydrationWarning
                      className="text-[10px] font-mono text-slate-500 shrink-0"
                    >
                      {formatEventTimestamp(ev.timestamp, isClient)}
                    </span>
                  </button>
                  {isExpanded && (
                    <pre className="px-3 pb-3 pt-1 text-[11px] font-mono text-slate-300 overflow-x-auto border-t border-slate-800/80">
                      {JSON.stringify(ev.payload, null, 2)}
                    </pre>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
