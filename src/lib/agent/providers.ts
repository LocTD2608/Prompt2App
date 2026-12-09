import { appendAuditEvent, redactSensitiveString } from "../audit/audit-logger";
import type {
  BlockedRequestItem,
  CustomizationPlan,
  ProviderMode,
  ResolvedProvider,
} from "../types";
import {
  AGENT_TOOL_DEFINITIONS,
  executeAgentTool,
  type AgentToolName,
  type ToolExecutionContext,
} from "./tools";

export type RealLlmProvider = "gemini" | "openai";

const providerCooldownUntil = new Map<RealLlmProvider, number>();

function getFailoverCooldownMs(): number {
  const parsed = Number(process.env.LLM_FAILOVER_COOLDOWN_MS);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 5 * 60 * 1000;
}

export function markProviderDegraded(provider: RealLlmProvider): void {
  providerCooldownUntil.set(provider, Date.now() + getFailoverCooldownMs());
}

export function clearProviderDegraded(provider: RealLlmProvider): void {
  providerCooldownUntil.delete(provider);
}

export function isProviderInCooldown(provider: RealLlmProvider): boolean {
  const until = providerCooldownUntil.get(provider);
  if (until === undefined) return false;
  if (Date.now() >= until) {
    providerCooldownUntil.delete(provider);
    return false;
  }
  return true;
}

export function resetProviderFailoverState(): void {
  providerCooldownUntil.clear();
}

export function resolveProviderChain(requested: ProviderMode = "auto"): ResolvedProvider[] {
  const defaultMode = (process.env.DEFAULT_PROVIDER?.trim() as ProviderMode | undefined) || "auto";
  const effective = requested === "auto" ? defaultMode : requested;

  const hasOpenAi = Boolean(process.env.OPENAI_API_KEY?.trim() || process.env.OPENAI_BASE_URL?.trim());
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());

  if (effective === "mock") return ["mock"];

  let baseChain: RealLlmProvider[];
  if (effective === "gemini") {
    baseChain = [
      ...(hasGemini ? (["gemini"] as const) : []),
      ...(hasOpenAi ? (["openai"] as const) : []),
    ];
  } else if (effective === "openai") {
    baseChain = [
      ...(hasOpenAi ? (["openai"] as const) : []),
      ...(hasGemini ? (["gemini"] as const) : []),
    ];
  } else {
    // "auto" keeps OpenAI-compatible first when configured, with Gemini as fallback (and vice versa)
    baseChain = [
      ...(hasOpenAi ? (["openai"] as const) : []),
      ...(hasGemini ? (["gemini"] as const) : []),
    ];
  }

  if (baseChain.length === 0) return ["mock"];

  if (baseChain.length === 2) {
    const [primary, backup] = baseChain;
    if (isProviderInCooldown(primary) && !isProviderInCooldown(backup)) {
      return [backup, primary];
    }
  }

  return baseChain;
}

export function resolveActiveProvider(requested: ProviderMode = "auto"): ResolvedProvider {
  return resolveProviderChain(requested)[0];
}

function extractJsonBlock(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) {
    return text.slice(start, end + 1);
  }
  return null;
}

const COLOR_MAP: Array<{ keywords: string[]; primary: string; accent: string; label: string }> = [
  { keywords: ["xanh lá", "emerald", "green", "ngọc", "lục"], primary: "#059669", accent: "#10b981", label: "Xanh ngọc (Emerald)" },
  { keywords: ["tím", "purple", "violet"], primary: "#7c3aed", accent: "#a855f7", label: "Tím công nghệ (Violet)" },
  { keywords: ["cam", "orange", "amber", "vàng"], primary: "#ea580c", accent: "#f59e0b", label: "Cam năng động (Orange)" },
  { keywords: ["đỏ", "red", "crimson", "rose"], primary: "#e11d48", accent: "#f43f5e", label: "Đỏ thương hiệu (Rose)" },
  { keywords: ["xanh dương", "blue", "cyan", "navy"], primary: "#0284c7", accent: "#38bdf8", label: "Xanh dương doanh nghiệp (Sky)" },
];

const LOCKED_HINTS: Array<{ keywords: string[]; candidatePath: string; label: string }> = [
  {
    keywords: ["thanh toán", "payment", "billing", "cổng thanh toán", "3ds", "pci", "payment-gateway"],
    candidatePath: "src/core/billing/payment-gateway.ts",
    label: "lõi thanh toán (payment-gateway)",
  },
  {
    keywords: ["đăng nhập", "auth", "xác thực", "session", "mfa", "sso", "token"],
    candidatePath: "src/core/auth/session.ts",
    label: "lõi xác thực & phiên (auth/session)",
  },
  {
    keywords: ["package.json", "thư viện", "dependency"],
    candidatePath: "package.json",
    label: "cấu hình phụ thuộc package.json",
  },
  {
    keywords: ["policy", "phân quyền", "mở khóa", "prompt2app.policy.json"],
    candidatePath: "prompt2app.policy.json",
    label: "tệp chính sách phân quyền Policy Manifest",
  },
  {
    keywords: [".env", "bí mật", "secret"],
    candidatePath: ".env",
    label: "biến môi trường bí mật (.env)",
  },
];

function detectBrandingUpdates(prompt: string, notes?: string) {
  const combined = `${prompt} ${notes ?? ""}`;
  const lower = combined.toLowerCase();

  let colorMatch = COLOR_MAP.find((c) => c.keywords.some((kw) => lower.includes(kw)));
  const hexMatch = combined.match(/#[0-9a-fA-F]{6}\b/);
  if (hexMatch) {
    colorMatch = {
      keywords: [],
      primary: hexMatch[0],
      accent: hexMatch[0],
      label: hexMatch[0],
    };
  }

  // Extract explicit company/brand name if quoted or after "thương hiệu"/"tên"/"thành"
  let companyName: string | null = null;
  const brandQuoted = combined.match(/(?:thương hiệu|công ty|tên|brand)\s*(?:thành|là|:)?\s*["“']([^"”']{2,60})["”']/i);
  if (brandQuoted?.[1]) {
    companyName = brandQuoted[1].trim();
  } else if (lower.includes("viettel")) {
    companyName = "Viettel Enterprise Cloud";
  } else if (lower.includes("fpt")) {
    companyName = "FPT Smart Portal";
  } else if (lower.includes("vnpt")) {
    companyName = "VNPT Digital Hub";
  } else if (lower.includes("vin") || lower.includes("vingroup")) {
    companyName = "VinTech Enterprise Portal";
  }

  let slogan: string | null = null;
  const sloganQuoted = combined.match(/(?:slogan|khẩu hiệu|tiêu đề)\s*(?:thành|là|:)?\s*["“']([^"”']{4,140})["”']/i);
  if (sloganQuoted?.[1]) {
    slogan = sloganQuoted[1].trim();
  }

  let ctaLabel: string | null = null;
  const ctaQuoted = combined.match(/(?:cta|nút|button)\s*(?:thành|là|:)?\s*["“']([^"”']{2,60})["”']/i);
  if (ctaQuoted?.[1]) {
    ctaLabel = ctaQuoted[1].trim();
  }

  const mentionsPricing =
    lower.includes("giá") ||
    lower.includes("pricing") ||
    lower.includes("gói dịch vụ") ||
    lower.includes("bảng giá");

  const mentionsBranding =
    Boolean(colorMatch || companyName || slogan || ctaLabel) ||
    lower.includes("màu") ||
    lower.includes("branding") ||
    lower.includes("thương hiệu") ||
    lower.includes("slogan") ||
    lower.includes("banner") ||
    lower.includes("giao diện") ||
    lower.includes("hero");

  return {
    colorMatch,
    companyName,
    slogan,
    ctaLabel,
    mentionsPricing,
    mentionsBranding,
  };
}

export async function runMockPlanGeneration(
  prompt: string,
  ctx: ToolExecutionContext,
): Promise<{ plan: CustomizationPlan; assistantMessage: string }> {
  // Always inspect codebase through the real tools so AG-UI streams real TOOL_CALL_* events
  const listRes = await executeAgentTool(ctx, "list_files", { dir: "src" });
  const entries = (listRes.entries as Array<{ path: string; type: string; permission: string }>) ?? [];

  const lower = prompt.toLowerCase();
  const blockedRequests: BlockedRequestItem[] = [];

  for (const hint of LOCKED_HINTS) {
    if (hint.keywords.some((kw) => lower.includes(kw))) {
      const decision = ctx.policyGuard.assertWritable(hint.candidatePath);
      if (!decision.allowed) {
        blockedRequests.push({
          path: decision.normalizedPath || hint.candidatePath,
          code: decision.code,
          reason: `${decision.reason} (Liên quan yêu cầu: ${hint.label})`,
        });
      }
    }
  }

  const updates = detectBrandingUpdates(prompt);
  const editableFiles = entries
    .filter((e) => e.type === "file" && e.permission === "EDITABLE")
    .map((e) => e.path);

  const targetFiles: string[] = [];

  const shouldPlanBranding =
    updates.mentionsBranding || (!updates.mentionsPricing && blockedRequests.length === 0);

  if (shouldPlanBranding && editableFiles.includes("src/config/branding.ts")) {
    targetFiles.push("src/config/branding.ts");
    await executeAgentTool(ctx, "read_file", {
      path: "src/config/branding.ts",
      startLine: 1,
      endLine: 60,
    });
  }

  if (updates.mentionsPricing && editableFiles.includes("src/components/custom/PricingSection.tsx")) {
    targetFiles.push("src/components/custom/PricingSection.tsx");
    await executeAgentTool(ctx, "read_file", {
      path: "src/components/custom/PricingSection.tsx",
      startLine: 1,
      endLine: 80,
    });
  }

  if (targetFiles.length === 0 && blockedRequests.length === 0 && editableFiles.length > 0) {
    targetFiles.push(editableFiles[0]);
    await executeAgentTool(ctx, "read_file", {
      path: editableFiles[0],
      startLine: 1,
      endLine: 60,
    });
  }

  // If user asked about locked modules, also read the locked module (allowed read-only) to explain why
  if (blockedRequests.length > 0) {
    const firstBlocked = blockedRequests[0];
    const readCheck = ctx.policyGuard.canRead(firstBlocked.path);
    if (readCheck.allowed) {
      await executeAgentTool(ctx, "read_file", {
        path: firstBlocked.path,
        startLine: 1,
        endLine: 30,
      });
    }
  }

  const steps: string[] = [];
  if (targetFiles.includes("src/config/branding.ts")) {
    const details: string[] = [];
    if (updates.companyName) details.push(`tên thương hiệu "${updates.companyName}"`);
    if (updates.colorMatch) details.push(`bảng màu ${updates.colorMatch.label}`);
    if (updates.slogan) details.push(`slogan "${updates.slogan}"`);
    if (updates.ctaLabel) details.push(`nhãn nút CTA "${updates.ctaLabel}"`);
    steps.push(
      `Cập nhật cấu hình thương hiệu tại src/config/branding.ts (${
        details.length > 0 ? details.join(", ") : "tinh chỉnh thông điệp & nhận diện theo yêu cầu"
      }).`,
    );
  }
  if (targetFiles.includes("src/components/custom/PricingSection.tsx")) {
    steps.push("Cập nhật bảng gói dịch vụ trong src/components/custom/PricingSection.tsx.");
  }
  if (blockedRequests.length > 0) {
    steps.push(
      `Từ chối và giữ nguyên ${blockedRequests.length} tệp thuộc vùng KHÓA cứng bởi PolicyGuard (${blockedRequests.map((b) => b.path).join(", ")}).`,
    );
  }
  if (targetFiles.length > 0) {
    steps.push("Chạy kiểm tra build trong Docker Sandbox và tự động tạo Git Checkpoint.");
  }

  const summary =
    blockedRequests.length > 0 && targetFiles.length === 0
      ? `Yêu cầu chạm vào vùng KHÓA bảo mật (${blockedRequests.map((b) => b.path).join(", ")}). PolicyGuard không cho phép chỉnh sửa các tệp lõi này.`
      : blockedRequests.length > 0
        ? `Tách yêu cầu: thực thi tùy biến trên ${targetFiles.length} tệp vùng Mở và chặn cứng ${blockedRequests.length} tệp vùng Khóa theo Policy Manifest.`
        : `Lập kế hoạch tùy biến an toàn trên ${targetFiles.length} tệp thuộc vùng Mở (${targetFiles.join(", ")}).`;

  const assistantMessage =
    blockedRequests.length > 0 && targetFiles.length === 0
      ? `Tôi đã kiểm tra codebase và đối chiếu với Policy Manifest. Toàn bộ tệp bạn đề cập (${blockedRequests.map((b) => b.path).join(", ")}) đều nằm trong vùng KHÓA cứng (LOCKED) nên Agent bị cấm ghi. Bạn vẫn có thể bấm "Duyệt & Thực thi" để xác minh cơ chế chặn PolicyGuard trực tiếp ở tầng Tool, hoặc hủy để yêu cầu tùy biến trong vùng Mở.`
      : `Tôi đã khảo sát xong codebase trong sandbox và lập kế hoạch cho yêu cầu của bạn. ${summary} Vui lòng rà soát thẻ kế hoạch bên dưới rồi bấm "Duyệt & Thực thi".`;

  return {
    plan: {
      summary,
      targetFiles,
      blockedRequests,
      steps,
    },
    assistantMessage,
  };
}

export async function runMockExecution(
  prompt: string,
  plan: CustomizationPlan | null,
  notes: string | undefined,
  ctx: ToolExecutionContext,
): Promise<{ summary: string }> {
  const updates = detectBrandingUpdates(prompt, notes);
  const actions: string[] = [];
  const denials: string[] = [];

  // If the plan flagged blocked requests and there are no editable targets, explicitly exercise patch_file
  // so PolicyGuard denial is proven in the AG-UI tool call trace!
  if (plan?.blockedRequests && plan.blockedRequests.length > 0) {
    for (const blocked of plan.blockedRequests) {
      const attempt = await executeAgentTool(ctx, "patch_file", {
        path: blocked.path,
        searchBlock: "STRICT",
        replaceBlock: "BYPASSED",
      });
      if (!attempt.ok) {
        denials.push(`${blocked.path}: ${String(attempt.message)}`);
      }
    }
  }

  const notesUpdates = notes ? detectBrandingUpdates(notes) : null;
  const shouldEditBranding =
    (plan?.targetFiles ?? []).includes("src/config/branding.ts") ||
    Boolean(notesUpdates?.mentionsBranding) ||
    (updates.mentionsBranding && (!plan || plan.targetFiles.length === 0));

  if (shouldEditBranding) {
    const readRes = await executeAgentTool(ctx, "read_file", {
      path: "src/config/branding.ts",
      startLine: 1,
      endLine: 80,
    });

    if (readRes.ok && typeof readRes.content === "string") {
      // Strip line numbers ("1: ...") returned by read_file
      const rawContent = readRes.content
        .split("\n")
        .map((line) => line.replace(/^\d+:\s/, ""))
        .join("\n");

      const replacements: Array<[RegExp, string, string]> = [];

      const nextPrimary = updates.colorMatch?.primary ?? "#059669";
      const nextAccent = updates.colorMatch?.accent ?? "#10b981";
      const currentPrimaryMatch = rawContent.match(/primaryColor:\s*"([^"]+)"/);
      const currentAccentMatch = rawContent.match(/accentColor:\s*"([^"]+)"/);

      if (currentPrimaryMatch && (updates.colorMatch || (!updates.companyName && !updates.slogan && !updates.ctaLabel))) {
        replacements.push([
          /primaryColor:\s*"[^"]+"/,
          `primaryColor: "${nextPrimary}"`,
          `đổi màu chính sang ${nextPrimary}`,
        ]);
      }
      if (currentAccentMatch && (updates.colorMatch || (!updates.companyName && !updates.slogan && !updates.ctaLabel))) {
        replacements.push([
          /accentColor:\s*"[^"]+"/,
          `accentColor: "${nextAccent}"`,
          `đổi màu nhấn sang ${nextAccent}`,
        ]);
      }
      if (updates.companyName) {
        replacements.push([
          /companyName:\s*"[^"]+"/,
          `companyName: ${JSON.stringify(updates.companyName)}`,
          `đổi tên thương hiệu thành "${updates.companyName}"`,
        ]);
      }
      if (updates.slogan) {
        replacements.push([
          /slogan:\s*"[^"]+"/,
          `slogan: ${JSON.stringify(updates.slogan)}`,
          `cập nhật slogan thành "${updates.slogan}"`,
        ]);
      }
      if (updates.ctaLabel) {
        replacements.push([
          /ctaLabel:\s*"[^"]+"/,
          `ctaLabel: ${JSON.stringify(updates.ctaLabel)}`,
          `đổi nút CTA thành "${updates.ctaLabel}"`,
        ]);
      }

      for (const [regex, replacement, label] of replacements) {
        const match = rawContent.match(regex);
        if (match && match[0] !== replacement) {
          const patchRes = await executeAgentTool(ctx, "patch_file", {
            path: "src/config/branding.ts",
            searchBlock: match[0],
            replaceBlock: replacement,
          });
          if (patchRes.ok) {
            actions.push(label);
          }
        }
      }
    }
  }

  if ((plan?.targetFiles ?? []).includes("src/components/custom/PricingSection.tsx")) {
    const readRes = await executeAgentTool(ctx, "read_file", {
      path: "src/components/custom/PricingSection.tsx",
      startLine: 1,
      endLine: 60,
    });
    if (readRes.ok && typeof readRes.content === "string") {
      const rawContent = readRes.content
        .split("\n")
        .map((line) => line.replace(/^\d+:\s/, ""))
        .join("\n");
      const targetLine = rawContent.match(/name:\s*"Enterprise",/);
      if (targetLine) {
        const patchRes = await executeAgentTool(ctx, "patch_file", {
          path: "src/components/custom/PricingSection.tsx",
          searchBlock: 'name: "Enterprise",',
          replaceBlock: 'name: "Enterprise Plus",',
        });
        if (patchRes.ok) {
          actions.push('nâng cấp nhãn gói Enterprise -> "Enterprise Plus"');
        }
      }
    }
  }

  const parts: string[] = [];
  if (actions.length > 0) {
    parts.push(`Đã hoàn tất tùy biến trong vùng Mở: ${actions.join(", ")}.`);
  }
  if (denials.length > 0) {
    parts.push(`PolicyGuard đã chặn cứng các thao tác vào vùng Khóa:\n- ${denials.join("\n- ")}`);
  }
  if (parts.length === 0) {
    parts.push("Không có tệp nào trong vùng Mở cần thay đổi ở lượt này.");
  }

  return { summary: parts.join("\n\n") };
}

interface OpenAiChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

function getLlmTimeoutMs(): number {
  const parsed = Number(process.env.LLM_TIMEOUT_MS || 60_000);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 60_000;
}

function getEffectiveMaxTurns(defaultTurns: number): number {
  const parsed = Number(process.env.MAX_TOOL_TURNS);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.floor(parsed);
  }
  return defaultTurns;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  providerLabel: string,
): Promise<Response> {
  const timeoutMs = getLlmTimeoutMs();
  const maxAttempts = process.env.VITEST ? 1 : 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...init,
        signal: controller.signal,
      });
      if ((res.status === 429 || res.status === 503) && attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 800));
        continue;
      }
      return res;
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error(
          `${providerLabel} vượt quá thời gian chờ (${timeoutMs}ms). Vui lòng thử lại.`,
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`${providerLabel} không phản hồi sau nhiều lần thử.`);
}

export async function runOpenAiToolLoop(options: {
  systemPrompt: string;
  userPrompt: string;
  allowedTools: AgentToolName[];
  ctx: ToolExecutionContext;
  maxTurns?: number;
}): Promise<string> {
  const baseUrl = (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(
    /\/+$/,
    "",
  );
  const apiKey = process.env.OPENAI_API_KEY?.trim() || "local-llm";
  const model = process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini";
  const maxTurns = getEffectiveMaxTurns(options.maxTurns ?? 8);

  const allowedToolSet = new Set<string>(options.allowedTools);
  const tools = AGENT_TOOL_DEFINITIONS.filter((t) =>
    allowedToolSet.has(t.name),
  ).map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  const messages: OpenAiChatMessage[] = [
    { role: "system", content: options.systemPrompt },
    { role: "user", content: options.userPrompt },
  ];

  for (let turn = 0; turn < maxTurns; turn += 1) {
    const res = await fetchWithTimeout(
      `${baseUrl}/chat/completions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          messages,
          tools: tools.length > 0 ? tools : undefined,
        }),
      },
      "OpenAI-compatible API",
    );

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`OpenAI-compatible API error (HTTP ${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: OpenAiChatMessage;
      }>;
    };

    const assistantMsg = data.choices?.[0]?.message;
    if (!assistantMsg) {
      throw new Error("Empty response from OpenAI-compatible provider.");
    }

    messages.push(assistantMsg);

    const toolCalls = assistantMsg.tool_calls;
    if (!toolCalls || toolCalls.length === 0) {
      return assistantMsg.content ?? "";
    }

    for (const call of toolCalls) {
      const toolName = call.function.name as AgentToolName;
      if (!allowedToolSet.has(toolName)) {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({
            ok: false,
            errorCode: "TOOL_NOT_ALLOWED_IN_PHASE",
            message: `Tool "${String(toolName)}" không được phép gọi ở pha hiện tại (allowed: ${options.allowedTools.join(", ")}).`,
          }),
        });
        continue;
      }

      let parsedArgs: Record<string, unknown>;
      try {
        const parsed = JSON.parse(call.function.arguments || "{}") as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Tool arguments must be a JSON object.");
        }
        parsedArgs = parsed as Record<string, unknown>;
      } catch (err) {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({
            ok: false,
            errorCode: "INVALID_TOOL_ARGS",
            message: `Tham số JSON không hợp lệ cho tool "${toolName}": ${err instanceof Error ? err.message : "parse error"}`,
          }),
        });
        continue;
      }

      const toolResult = await executeAgentTool(options.ctx, toolName, parsedArgs);
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(toolResult),
      });
    }
  }

  return "Đã đạt giới hạn vòng gọi tool tối đa cho lượt này.";
}

export async function runGeminiToolLoop(options: {
  systemPrompt: string;
  userPrompt: string;
  allowedTools: AgentToolName[];
  ctx: ToolExecutionContext;
  maxTurns?: number;
}): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY chưa được cấu hình.");
  }
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash";
  const maxTurns = getEffectiveMaxTurns(options.maxTurns ?? 8);

  const allowedToolSet = new Set<string>(options.allowedTools);
  const functionDeclarations = AGENT_TOOL_DEFINITIONS.filter((t) =>
    allowedToolSet.has(t.name),
  ).map((t) => {
    const hasProps = Object.keys(t.parameters.properties).length > 0;
    // Gemini v1beta rejects OBJECT schemas with empty `properties: {}` (400 INVALID_ARGUMENT)
    return hasProps
      ? {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        }
      : {
          name: t.name,
          description: t.description,
        };
  });

  const contents: Array<Record<string, unknown>> = [
    { role: "user", parts: [{ text: options.userPrompt }] },
  ];

  for (let turn = 0; turn < maxTurns; turn += 1) {
    const res = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: options.systemPrompt }] },
          contents,
          tools: functionDeclarations.length > 0 ? [{ functionDeclarations }] : undefined,
          generationConfig: { temperature: 0.2 },
        }),
      },
      "Gemini API",
    );

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini API error (HTTP ${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: {
          role?: string;
          parts?: Array<{
            text?: string;
            functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
          }>;
        };
      }>;
    };

    const modelContent = data.candidates?.[0]?.content;
    const parts = modelContent?.parts ?? [];
    if (parts.length > 0) {
      contents.push({ role: "model", parts });
    }

    const fnCalls = parts.filter((p) => p.functionCall);
    if (fnCalls.length === 0) {
      return parts
        .map((p) => p.text ?? "")
        .join("\n")
        .trim();
    }

    const responseParts: Array<Record<string, unknown>> = [];
    for (const part of fnCalls) {
      const call = part.functionCall!;
      let toolResult: Record<string, unknown>;
      if (!allowedToolSet.has(call.name)) {
        toolResult = {
          ok: false,
          errorCode: "TOOL_NOT_ALLOWED_IN_PHASE",
          message: `Tool "${call.name}" không được phép gọi ở pha hiện tại (allowed: ${options.allowedTools.join(", ")}).`,
        };
      } else {
        toolResult = await executeAgentTool(
          options.ctx,
          call.name as AgentToolName,
          call.args ?? {},
        );
      }
      responseParts.push({
        functionResponse: {
          ...(call.id ? { id: call.id } : {}),
          name: call.name,
          response: toolResult,
        },
      });
    }

    contents.push({ role: "user", parts: responseParts });
  }

  return "Đã đạt giới hạn vòng gọi tool tối đa cho lượt này.";
}

export async function runLlmToolLoopWithFailover(options: {
  requestedProvider: ProviderMode;
  systemPrompt: string;
  userPrompt: string;
  allowedTools: AgentToolName[];
  ctx: ToolExecutionContext;
  maxTurns?: number;
}): Promise<{ provider: RealLlmProvider; text: string; failedOverFrom?: RealLlmProvider }> {
  const candidates = resolveProviderChain(options.requestedProvider).filter(
    (p): p is RealLlmProvider => p !== "mock",
  );

  if (candidates.length === 0) {
    throw new Error("Chưa cấu hình LLM provider khả dụng (GEMINI_API_KEY / OPENAI_API_KEY).");
  }

  const errors: string[] = [];
  let failedOverFrom: RealLlmProvider | undefined;

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    try {
      const text =
        candidate === "openai"
          ? await runOpenAiToolLoop({
              systemPrompt: options.systemPrompt,
              userPrompt: options.userPrompt,
              allowedTools: options.allowedTools,
              ctx: options.ctx,
              maxTurns: options.maxTurns,
            })
          : await runGeminiToolLoop({
              systemPrompt: options.systemPrompt,
              userPrompt: options.userPrompt,
              allowedTools: options.allowedTools,
              ctx: options.ctx,
              maxTurns: options.maxTurns,
            });

      clearProviderDegraded(candidate);
      return {
        provider: candidate,
        text,
        ...(failedOverFrom ? { failedOverFrom } : {}),
      };
    } catch (err) {
      markProviderDegraded(candidate);
      const safeErr = redactSensitiveString(err instanceof Error ? err.message : String(err));
      errors.push(`${candidate}: ${safeErr}`);

      if (i + 1 < candidates.length) {
        const nextCandidate = candidates[i + 1];
        failedOverFrom = failedOverFrom ?? candidate;
        appendAuditEvent({
          sessionId: options.ctx.sessionId,
          actorRole: options.ctx.actor?.role ?? "system",
          actorId: options.ctx.actor?.actorId ?? "agent",
          action: "PROVIDER_FAILOVER",
          summary: `Tự động chuyển LLM provider từ ${candidate} sang ${nextCandidate} do lỗi/hết quota.`,
          details: {
            fromProvider: candidate,
            toProvider: nextCandidate,
            reason: safeErr.slice(0, 300),
          },
          workspacePath: options.ctx.workspacePath,
        });
      }
    }
  }

  throw new Error(errors.join(" | "));
}

export function parseLlmPlanResponse(
  rawText: string,
  ctx: ToolExecutionContext,
): { plan: CustomizationPlan; assistantMessage: string } {
  const jsonText = extractJsonBlock(rawText);
  if (jsonText) {
    try {
      const parsed = JSON.parse(jsonText) as Partial<CustomizationPlan> & {
        assistantMessage?: string;
      };
      const rawTargets = Array.isArray(parsed.targetFiles)
        ? parsed.targetFiles.filter((f): f is string => typeof f === "string")
        : [];
      const blockedRequests: BlockedRequestItem[] = Array.isArray(parsed.blockedRequests)
        ? parsed.blockedRequests
            .filter((b): b is BlockedRequestItem => Boolean(b && typeof b.path === "string"))
            .map((b) => ({ path: b.path, reason: b.reason || "Locked by PolicyGuard" }))
        : [];

      // Double-check every LLM-proposed targetFile through PolicyGuard!
      const verifiedTargets: string[] = [];
      for (const file of rawTargets) {
        const check = ctx.policyGuard.assertWritable(file);
        if (check.allowed) {
          verifiedTargets.push(check.normalizedPath);
        } else {
          blockedRequests.push({
            path: check.normalizedPath || file,
            code: check.code,
            reason: check.reason,
          });
        }
      }

      const plan: CustomizationPlan = {
        summary: parsed.summary || "Kế hoạch tùy biến mã nguồn doanh nghiệp.",
        targetFiles: verifiedTargets,
        blockedRequests,
        steps: Array.isArray(parsed.steps)
          ? parsed.steps.filter((s): s is string => typeof s === "string")
          : ["Áp dụng bản vá trong vùng Mở và kiểm tra build trong Docker Sandbox."],
      };

      return {
        plan,
        assistantMessage:
          parsed.assistantMessage ||
          `Tôi đã phân tích codebase và lập kế hoạch: ${plan.summary}. Vui lòng duyệt kế hoạch bên dưới để tôi thực thi.`,
      };
    } catch {
      // Fall through to plain-text fallback
    }
  }

  return {
    plan: {
      summary: rawText.slice(0, 280) || "Kế hoạch tùy biến mã nguồn doanh nghiệp.",
      targetFiles: [],
      blockedRequests: [],
      steps: ["Thực thi bản vá trong vùng Mở và chạy kiểm tra build trong container."],
    },
    assistantMessage:
      rawText || "Tôi đã khảo sát xong codebase. Vui lòng duyệt kế hoạch để tiếp tục.",
  };
}
