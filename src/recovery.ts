import { isContextOverflow, isRetryableAssistantError } from "@earendil-works/pi-ai";

import { assistantMessageForOverflowCheck } from "./recovery-adapters.ts";
import { terminalLine, terminalText } from "./terminal-text.ts";
import { isRecord } from "./validation.ts";

export const CONTEXT_OVERFLOW_SIGNATURE = "context_overflow";

/** Host AgentSession performs one overflow compact-and-retry before giving up. */
export const MAX_CONTEXT_COMPACTION_RETRIES = 1;
export const HOST_OVERFLOW_RECOVERY_REASON = "recovering from context overflow";

const RECOVERY_PENDING_ATTENTION_SUFFIX =
  "wait for host retry/compaction or send a new user message if it does not recover.";

export interface AssistantErrorMessage {
  role: string;
  stopReason?: string;
  errorMessage?: string;
  provider?: string;
  usage?: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
}

export interface ErrorRecoveryCounters {
  signature: string | null;
  transientAttempts: number;
  compactionAttempts: number;
}

export function createErrorRecoveryCounters(): ErrorRecoveryCounters {
  return {
    signature: null,
    transientAttempts: 0,
    compactionAttempts: 0,
  };
}

function isAssistantErrorUsage(usage: unknown): boolean {
  return (
    isRecord(usage) &&
    Number.isFinite(usage["input"]) &&
    Number.isFinite(usage["output"]) &&
    (usage["cacheRead"] === undefined || Number.isFinite(usage["cacheRead"])) &&
    (usage["cacheWrite"] === undefined || Number.isFinite(usage["cacheWrite"]))
  );
}

export function isErrorAssistantMessage(
  message: unknown,
): message is AssistantErrorMessage & { role: "assistant"; stopReason: "error" } {
  return (
    isRecord(message) &&
    message["role"] === "assistant" &&
    message["stopReason"] === "error" &&
    (message["errorMessage"] === undefined || typeof message["errorMessage"] === "string") &&
    (message["provider"] === undefined || typeof message["provider"] === "string") &&
    (message["usage"] === undefined || isAssistantErrorUsage(message["usage"]))
  );
}

export function isSuccessfulAssistantTurn(message: AssistantErrorMessage): boolean {
  if (message.role !== "assistant") {
    return false;
  }
  return message.stopReason !== "error" && message.stopReason !== "aborted";
}

export function isAssistantContextOverflow(
  message: AssistantErrorMessage,
  contextWindow: number,
): boolean {
  if (message.role !== "assistant") {
    return false;
  }
  if (contextWindow <= 0) {
    return isContextOverflowError(message.errorMessage, message.provider);
  }
  return isContextOverflow(assistantMessageForOverflowCheck(message), contextWindow);
}

export function isContextOverflowError(
  errorMessage: string | undefined,
  provider?: string,
): boolean {
  return isContextOverflow(
    assistantMessageForOverflowCheck({
      stopReason: "error",
      errorMessage: errorMessage ?? "",
      provider,
    }),
  );
}

export function isProviderLimitError(errorMessage?: string): boolean {
  const message = errorMessage ?? "";
  return (
    /GoUsageLimitError|FreeUsageLimitError|Monthly usage limit reached|usage limit has been reached|available balance|insufficient_quota|out of budget|quota exceeded/i.test(
      message,
    ) ||
    /\bexceeded\b.{0,30}\bquota\b/i.test(message) ||
    /\bbilling[ _](?:hard[ _])?limit[ _](?:has been )?(?:reached|exceeded)\b/i.test(message) ||
    // A rotation explanation can report shared depletion with or without a provider error prefix.
    /\bChatGPT rotation: [^\r\n]*\b(?:reported a usage limit earlier|is depleted per CodexBar)\b/i.test(
      message,
    )
  );
}

/**
 * Delegates transient provider/transport classification to `@earendil-works/pi-ai`'s `isRetryableAssistantError`.
 * Context overflow is not transient retryable because host compaction handles that path.
 * Terminal quota, billing, and provider-limit errors are not retryable even when they contain 429 or rate-limit wording.
 */
export function isRetryableTransientError(errorMessage: string | undefined): boolean {
  if (errorMessage === undefined || errorMessage.length === 0) {
    return false;
  }
  if (isContextOverflowError(errorMessage)) {
    return false;
  }
  if (isProviderLimitError(errorMessage)) {
    return false;
  }
  return isRetryableAssistantError(
    assistantMessageForOverflowCheck({
      stopReason: "error",
      errorMessage,
    }),
  );
}

function normalizeTransientSignature(line: string): string {
  return line
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\breq[_-][a-z0-9-]+\b/gi, "req_<id>")
    .replace(/\b\d{4,}\b/g, "<n>")
    .slice(0, 200);
}

export function failureSignature(errorMessage?: string): string {
  if (isContextOverflowError(errorMessage)) {
    return CONTEXT_OVERFLOW_SIGNATURE;
  }
  const message = (errorMessage ?? "unknown_error").trim();
  const firstLine = message.split("\n")[0] ?? message;
  return normalizeTransientSignature(terminalText(firstLine));
}

/** Resets transient retry counters when the failure signature changes; overflow compaction attempts are independent. */
export function countersForFailureSignature(
  counters: ErrorRecoveryCounters,
  signature: string,
): ErrorRecoveryCounters {
  if (counters.signature === signature) {
    return counters;
  }
  return {
    signature,
    transientAttempts: 0,
    compactionAttempts: counters.compactionAttempts,
  };
}

export type RecoveryAttention =
  | { kind: "pending"; reason: string }
  | { kind: "paused"; reason: string };

export function createRecoveryPendingAttention(reason: string): RecoveryAttention {
  return { kind: "pending", reason };
}

export function createRecoveryPausedAttention(reason: string): RecoveryAttention {
  return { kind: "paused", reason };
}

export function recoveryPendingAttentionMessage(reason: string): string {
  return `Goal recovery pending (${terminalLine(reason)}); ${RECOVERY_PENDING_ATTENTION_SUFFIX}`;
}

export function recoveryPausedAttentionMessage(reason: string): string {
  return `Goal needs attention (${terminalLine(reason)}). Use /goal resume to continue.`;
}

export function formatRecoveryAttention(attention: RecoveryAttention | null): string | null {
  if (!attention) {
    return null;
  }
  return attention.kind === "pending"
    ? recoveryPendingAttentionMessage(attention.reason)
    : recoveryPausedAttentionMessage(attention.reason);
}

export function isRecoveryPendingAttention(
  attention: RecoveryAttention | null,
): attention is Extract<RecoveryAttention, { kind: "pending" }> {
  return attention?.kind === "pending";
}

export function reasonFromRecoveryPendingAttention(
  attention: RecoveryAttention | null,
): string | null {
  return attention?.kind === "pending" ? attention.reason : null;
}

/** Paused goals use /goal resume guidance in footer attention copy. */
export function recoveryAttentionMessage(reason: string): string {
  return recoveryPausedAttentionMessage(reason);
}
