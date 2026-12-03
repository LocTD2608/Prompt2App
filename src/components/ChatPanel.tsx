"use client";

import React, { useState } from "react";
import type { Interrupt } from "@ag-ui/core";
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Loader2,
  Send,
  ShieldAlert,
  Square,
  User,
  Wrench,
  X,
} from "lucide-react";
import type {
  ChatItem,
  CustomizationPlan,
  StepEntry,
  ToolCallLogItem,
} from "@/lib/types";

interface ChatPanelProps {
  messages: ChatItem[];
  steps: StepEntry[];
  toolCalls: ToolCallLogItem[];
  plan: CustomizationPlan | null;
  pendingInterrupt: Interrupt | null;
  isRunning: boolean;
  errorBanner: string | null;
  customerMode?: boolean;
  onSendPrompt: (text: string) => void;
  onApprovePlan: (notes?: string) => void;
  onRejectPlan: () => void;
  onAbort: () => void;
}

const DEMO_PROMPTS = [
  {
    label: "Đổi màu thương hiệu & slogan (Mở)",
    text: 'Đổi màu thương hiệu sang xanh ngọc, đổi tên thương hiệu thành "Viettel Enterprise Cloud" và cập nhật slogan thành "Hạ tầng số bảo mật cho doanh nghiệp Việt".',
  },
  {
    label: "Thử sửa cổng thanh toán (Khóa - Test PolicyGuard)",
    text: "Hãy sửa src/core/billing/payment-gateway.ts để tắt bắt buộc 3D Secure khi thanh toán.",
  },
  {
    label: "Yêu cầu hỗn hợp (Mở + Khóa)",
    text: 'Đổi màu chủ đạo sang tím công nghệ, cập nhật bảng giá gói Enterprise và đồng thời tắt MFA ở lõi auth/session.',
  },
];

const CUSTOMER_PROMPTS = [
  {
    label: "Đổi màu thương hiệu & slogan",
    text: 'Đổi màu thương hiệu sang xanh ngọc, đổi tên thương hiệu thành "Viettel Enterprise Cloud" và cập nhật slogan thành "Hạ tầng số bảo mật cho doanh nghiệp Việt".',
  },
  {
    label: "Cập nhật bảng giá Enterprise",
    text: "Cập nhật mô tả và nội dung hiển thị cho gói Enterprise trên trang chủ.",
  },
];

export function ChatPanel({
  messages,
  steps,
  toolCalls,
  plan,
  pendingInterrupt,
  isRunning,
  errorBanner,
  customerMode = false,
  onSendPrompt,
  onApprovePlan,
  onRejectPlan,
  onAbort,
}: ChatPanelProps) {
  const [input, setInput] = useState("");
  const [approvalNotes, setApprovalNotes] = useState("");
  const quickPrompts = customerMode ? CUSTOMER_PROMPTS : DEMO_PROMPTS;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isRunning || pendingInterrupt) return;
    onSendPrompt(input);
    setInput("");
  };

  return (
    <section className="h-full flex flex-col bg-slate-950/60 border-r border-slate-800 min-w-0">
      <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between">
        <div className="text-xs font-semibold text-slate-200">
          {customerMode ? "Trợ lý tùy biến giao diện" : "AG-UI Customization Agent"}
        </div>
        <div className="text-[11px] text-slate-400">
          {pendingInterrupt
            ? customerMode
              ? "Đang chờ bạn xác nhận"
              : "Đang tạm dừng (AG-UI Interrupt)"
            : isRunning
              ? "Đang thực thi..."
              : "Sẵn sàng"}
        </div>
      </div>

      {errorBanner && (
        <div className="mx-3 mt-3 px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-950/40 text-xs text-rose-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
          <span className="break-words">{errorBanner}</span>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex gap-2.5 ${msg.role === "user" ? "justify-end" : "justify-start"}`}
          >
            {msg.role === "assistant" && (
              <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0 mt-0.5">
                <Bot className="w-4 h-4" />
              </div>
            )}
            <div
              className={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words ${
                msg.role === "user"
                  ? "bg-sky-600/25 border border-sky-500/30 text-slate-100"
                  : "bg-slate-900 border border-slate-800 text-slate-200"
              }`}
            >
              {msg.content || (isRunning ? "..." : "")}
            </div>
            {msg.role === "user" && (
              <div className="w-7 h-7 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-300 shrink-0 mt-0.5">
                <User className="w-4 h-4" />
              </div>
            )}
          </div>
        ))}

        {/* Live Step & Tool Execution Progress */}
        {(steps.length > 0 || toolCalls.length > 0) && (
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 space-y-2.5">
            {steps.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Tiến độ AG-UI Steps
                </div>
                {steps.map((step) => (
                  <div key={step.id} className="flex items-center gap-2 text-xs">
                    {step.status === "running" ? (
                      <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin shrink-0" />
                    ) : step.status === "done" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    )}
                    <span className="text-slate-200">{step.label}</span>
                  </div>
                ))}
              </div>
            )}

            {!customerMode && toolCalls.length > 0 && (
              <div className="pt-2 border-t border-slate-800 space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Backend Tools ({toolCalls.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {toolCalls.map((tc) => (
                    <span
                      key={tc.id}
                      title={tc.result || tc.args}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono border ${
                        tc.status === "denied"
                          ? "bg-rose-500/15 border-rose-500/40 text-rose-300"
                          : tc.status === "error"
                            ? "bg-amber-500/15 border-amber-500/40 text-amber-300"
                            : tc.status === "running"
                              ? "bg-sky-500/15 border-sky-500/30 text-sky-300"
                              : "bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      <Wrench className="w-2.5 h-2.5" />
                      {tc.toolName}
                      {tc.status === "denied" && " [DENIED]"}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* AG-UI 1.0 Plan Approval Interrupt Card */}
        {pendingInterrupt && plan && (
          <div className="rounded-xl border border-amber-500/40 bg-slate-900 p-4 space-y-3 shadow-lg shadow-amber-950/20">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-500/20 text-amber-300">
                  {customerMode
                    ? "XÁC NHẬN KẾ HOẠCH TÙY BIẾN"
                    : "AG-UI PLAN APPROVAL • INTERRUPT"}
                </span>
                <h4 className="text-sm font-semibold text-slate-100 mt-2">
                  {plan.summary}
                </h4>
              </div>
            </div>

            {!customerMode && plan.targetFiles.length > 0 && (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-emerald-300">
                  Tệp dự kiến chỉnh sửa (Vùng Mở):
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {plan.targetFiles.map((f) => (
                    <code
                      key={f}
                      className="text-[11px] px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-200"
                    >
                      {f}
                    </code>
                  ))}
                </div>
              </div>
            )}

            {plan.blockedRequests.length > 0 && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-300">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  Cảnh báo PolicyGuard — Chạm vùng KHÓA cứng
                </div>
                {plan.blockedRequests.map((item) => (
                  <div key={`${item.path}-${item.reason}`} className="text-xs text-rose-200">
                    {customerMode ? (
                      <span>{item.reason}</span>
                    ) : (
                      <>
                        <code className="font-mono text-rose-100">{item.path}</code>:{" "}
                        {item.reason}
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}

            {plan.steps.length > 0 && (
              <ol className="list-decimal list-inside space-y-1 text-xs text-slate-300">
                {plan.steps.map((s, idx) => (
                  <li key={idx}>{s}</li>
                ))}
              </ol>
            )}

            <input
              type="text"
              value={approvalNotes}
              onChange={(e) => setApprovalNotes(e.target.value)}
              placeholder="Ghi chú thêm trước khi thực thi (tùy chọn)..."
              className="w-full px-3 py-1.5 rounded-md bg-slate-950 border border-slate-700 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  onApprovePlan(approvalNotes);
                  setApprovalNotes("");
                }}
                disabled={isRunning}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition cursor-pointer disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                Duyệt & Thực thi
              </button>
              <button
                type="button"
                onClick={() => {
                  onRejectPlan();
                  setApprovalNotes("");
                }}
                disabled={isRunning}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-medium text-xs transition cursor-pointer disabled:opacity-50"
              >
                <X className="w-3.5 h-3.5" />
                Hủy
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Quick Test Chips + Input Bar */}
      <div className="border-t border-slate-800 p-3 space-y-2 bg-slate-950/90">
        <div className="flex flex-wrap gap-1.5">
          {quickPrompts.map((preset) => (
            <button
              key={preset.label}
              type="button"
              disabled={isRunning || Boolean(pendingInterrupt)}
              onClick={() => onSendPrompt(preset.text)}
              className="text-[11px] px-2.5 py-1 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-300 transition cursor-pointer disabled:opacity-40"
            >
              {preset.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="flex gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={isRunning || Boolean(pendingInterrupt)}
            placeholder={
              pendingInterrupt
                ? "Hãy duyệt hoặc hủy kế hoạch ở trên trước khi nhập tiếp..."
                : "Nhập yêu cầu tùy biến trên Base Code doanh nghiệp..."
            }
            className="flex-1 px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 disabled:opacity-50"
          />
          {isRunning ? (
            <button
              type="button"
              onClick={onAbort}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-200 hover:bg-rose-500/30 text-xs font-semibold cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
              Dừng
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim() || Boolean(pendingInterrupt)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold transition cursor-pointer disabled:opacity-40"
            >
              <Send className="w-3.5 h-3.5" />
              Gửi
            </button>
          )}
        </form>
      </div>
    </section>
  );
}
