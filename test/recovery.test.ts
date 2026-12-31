import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { pendingRecoveryShutdownReason } from "../src/goal-runtime-session-handlers.ts";
import {
  CONTEXT_OVERFLOW_SIGNATURE,
  HOST_OVERFLOW_RECOVERY_REASON,
  createRecoveryPausedAttention,
  createRecoveryPendingAttention,
  failureSignature,
  isAssistantContextOverflow,
  isContextOverflowError,
  isProviderLimitError,
  isRecoveryPendingAttention,
  isRetryableTransientError,
  isSuccessfulAssistantTurn,
  reasonFromRecoveryPendingAttention,
  recoveryAttentionMessage,
  recoveryPendingAttentionMessage,
} from "../src/recovery.ts";
import {
  createGoalRecoveryMachine,
  isRepeatOverflowCompactionDue,
  recoveryPhaseBlocksContinuation,
  recoveryPhaseNeedsUserStartTurn,
  type GoalRecoveryMachineState,
  type RecoveryPhase,
} from "../src/recovery-machine.ts";
import { createThreadGoal } from "../src/state.ts";

const terminalProviderLimitErrors = [
  "insufficient_quota 429",
  "available balance",
  "quota exceeded",
  "You exceeded your current quota, please check your plan and billing details",
  "billing_hard_limit_reached",
  "Billing hard limit has been reached",
  "billing limit exceeded",
  "GoUsageLimitError",
  "FreeUsageLimitError",
  "Monthly usage limit reached",
  "usage limit has been reached",
  "out of budget",
  "ChatGPT rotation: openai reported a usage limit earlier",
  "ChatGPT rotation: openai is depleted per CodexBar",
] as const;

nodeTest("classifies context overflow, retryable transient, and provider-limit errors", () => {
  for (const overflow of [
    "context_length_exceeded: prompt too large",
    "prompt is too long: 213462 tokens > 200000 maximum",
    '413 {"error":{"type":"request_too_large"}}',
    "The input token count (1196265) exceeds the maximum number of tokens allowed (1048575)",
    "too many tokens",
    "token limit exceeded",
  ]) {
    assert.equal(isContextOverflowError(overflow), true, overflow);
  }
  assert.equal(isContextOverflowError("rate limit exceeded"), false);

  assert.equal(
    isAssistantContextOverflow(
      { role: "assistant", stopReason: "stop", usage: { input: 130_000, output: 0, cacheRead: 0 } },
      128_000,
    ),
    true,
  );
  assert.equal(
    isAssistantContextOverflow(
      {
        role: "assistant",
        stopReason: "length",
        usage: { input: 127_000, output: 0, cacheRead: 1_000 },
      },
      128_000,
    ),
    true,
  );
  assert.equal(
    isAssistantContextOverflow(
      { role: "assistant", stopReason: "stop", usage: { input: 1_000, output: 500 } },
      128_000,
    ),
    false,
  );
  assert.equal(
    isAssistantContextOverflow(
      { role: "assistant", stopReason: "error", errorMessage: "context_length_exceeded" },
      0,
    ),
    true,
  );
  assert.equal(isAssistantContextOverflow({ role: "user", stopReason: "stop" }, 128_000), false);

  for (const transient of [
    "HTTP 429 too many requests",
    "HTTP 500 internal server error",
    "HTTP 502 bad gateway",
    "HTTP 503 service unavailable",
    "websocket closed",
    "exceeded request buffer limit while retrying upstream",
    "cut short after the reply had begun",
  ]) {
    assert.equal(isRetryableTransientError(transient), true, transient);
  }

  for (const nonRetryable of [
    "Invalid tool call id req_abc429def",
    "max_tokens 50000 invalid",
    "context_length_exceeded",
    "invalid api key",
    "",
    undefined,
  ]) {
    assert.equal(isRetryableTransientError(nonRetryable), false, String(nonRetryable));
  }

  for (const limitError of terminalProviderLimitErrors) {
    assert.equal(isProviderLimitError(limitError), true, limitError);
    assert.equal(isRetryableTransientError(limitError), false, limitError);
  }

  for (const nonLimit of [
    "invalid tool call state: malformed function arguments",
    "invalid api key",
    "billing",
    "billing address invalid",
    undefined,
  ]) {
    assert.equal(isProviderLimitError(nonLimit), false, String(nonLimit));
  }

  assert.equal(isSuccessfulAssistantTurn({ role: "assistant", stopReason: "stop" }), true);
  assert.equal(isSuccessfulAssistantTurn({ role: "assistant", stopReason: "toolUse" }), true);
  assert.equal(isSuccessfulAssistantTurn({ role: "assistant", stopReason: "error" }), false);
  assert.equal(isSuccessfulAssistantTurn({ role: "assistant", stopReason: "aborted" }), false);
  assert.equal(isSuccessfulAssistantTurn({ role: "user", stopReason: "stop" }), false);
});

nodeTest(
  "sanitizes signatures and recovery attention text and preserves structured reasons",
  () => {
    const ansiReason = "\x1b[31merror\x1b[0m\x1b]0;hidden\x07\x00\x85now";
    assert.equal(failureSignature(`${ansiReason}\ntrace`), "error now");
    assert.equal(recoveryAttentionMessage(ansiReason), recoveryAttentionMessage("error now"));
    assert.equal(
      recoveryPendingAttentionMessage(ansiReason),
      recoveryPendingAttentionMessage("error now"),
    );

    assert.equal(
      failureSignature("prompt is too long: 100000 tokens > 128000 maximum"),
      CONTEXT_OVERFLOW_SIGNATURE,
    );
    assert.equal(
      failureSignature("prompt is too long: 200000 tokens > 256000 maximum"),
      CONTEXT_OVERFLOW_SIGNATURE,
    );
    assert.equal(failureSignature("first line\nsecond line"), "first line");
    assert.equal(
      failureSignature("HTTP 500 req_abc123 12345678-1234-1234-1234-123456789abc 12345"),
      "HTTP 500 req_<id> <id> <n>",
    );
    assert.equal(failureSignature(), "unknown_error");

    const structuredReason = "provider error (weird ) parens; slash /goal resume\nsecond line";
    const pending = createRecoveryPendingAttention(structuredReason);
    assert.equal(isRecoveryPendingAttention(pending), true);
    assert.equal(reasonFromRecoveryPendingAttention(pending), structuredReason);
    assert.equal(
      recoveryPendingAttentionMessage(pending.reason),
      "Goal recovery pending (provider error (weird ) parens; slash /goal resume second line); wait for host retry/compaction or send a new user message if it does not recover.",
    );
    assert.equal(
      recoveryAttentionMessage(structuredReason),
      "Goal needs attention (provider error (weird ) parens; slash /goal resume second line). Use /goal resume to continue.",
    );
    assert.equal(
      isRecoveryPendingAttention(createRecoveryPausedAttention(structuredReason)),
      false,
    );
    assert.equal(isRecoveryPendingAttention(null), false);
    assert.equal(reasonFromRecoveryPendingAttention(null), null);

    const activeGoal = createThreadGoal("ship it");
    assert.equal(
      pendingRecoveryShutdownReason({
        recoveryState: { attention: pending },
        getGoal: () => activeGoal,
      }),
      structuredReason,
    );
    assert.equal(
      pendingRecoveryShutdownReason({
        recoveryState: { attention: createRecoveryPausedAttention(structuredReason) },
        getGoal: () => activeGoal,
      }),
      null,
    );
  },
);

nodeTest(
  "overflow compaction attempts share one signature, survive transient errors, and hit host cap",
  () => {
    const state = createGoalRecoveryMachine();

    const firstOverflow = state.planRecoveryForAssistantError({
      role: "assistant",
      stopReason: "error",
      errorMessage: "prompt is too long: 100000 tokens > 200000 maximum",
    });
    assert.equal(firstOverflow.type, "noop");
    assert.equal(state.counters.compactionAttempts, 1);
    assert.equal(state.counters.signature, CONTEXT_OVERFLOW_SIGNATURE);

    state.beginHostOverflowRecovery();
    const transient = state.planRecoveryForAssistantError({
      role: "assistant",
      stopReason: "error",
      errorMessage: "websocket closed",
    });
    assert.equal(transient.type, "pending");
    assert.equal(state.counters.compactionAttempts, 1);
    assert.equal(state.counters.transientAttempts, 1);
    assert.equal(state.counters.signature, "websocket closed");

    // Host overflow compaction clears overflow pending attention and transient attempts but keeps compactionAttempts.
    state.onRecoverySessionCompact();
    assert.equal(state.attention, null);
    assert.equal(state.counters.compactionAttempts, 1);
    assert.equal(state.counters.transientAttempts, 0);

    const secondOverflow = state.planRecoveryForAssistantError({
      role: "assistant",
      stopReason: "error",
      errorMessage:
        "The input token count (1196265) exceeds the maximum number of tokens allowed (1048575)",
    });
    assert.equal(secondOverflow.type, "pause");
    assert.equal(state.counters.compactionAttempts, 2);
    assert.equal(state.counters.signature, CONTEXT_OVERFLOW_SIGNATURE);
  },
);

nodeTest(
  "silent context overflow increments compaction attempts and triggers repeat cap check",
  () => {
    const state = createGoalRecoveryMachine();
    assert.equal(isRepeatOverflowCompactionDue(state), false);

    const first = state.planRecoveryForSilentContextOverflow();
    assert.equal(first.type, "noop");
    assert.equal(state.counters.compactionAttempts, 1);
    assert.equal(state.counters.signature, CONTEXT_OVERFLOW_SIGNATURE);
    assert.equal(isRepeatOverflowCompactionDue(state), true);

    const second = state.planRecoveryForSilentContextOverflow();
    assert.equal(second.type, "pause");
  },
);

nodeTest(
  "transient errors stay pending without pause caps, while non-retryable and provider-limit errors pause immediately",
  () => {
    const state = createGoalRecoveryMachine();

    for (const errorMessage of [
      "HTTP 500 internal server error",
      "HTTP 502 bad gateway",
      "HTTP 503 service unavailable",
    ]) {
      const action = state.planRecoveryForAssistantError({
        role: "assistant",
        stopReason: "error",
        errorMessage,
      });
      assert.equal(action.type, "pending");
      assert.equal(state.counters.transientAttempts, 1);
    }

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const action = state.planRecoveryForAssistantError({
        role: "assistant",
        stopReason: "error",
        errorMessage: "websocket closed",
      });
      assert.equal(action.type, "pending");
      assert.equal(state.counters.transientAttempts, attempt);
    }

    // Threshold compaction preserves non-overflow pending attention and counters.
    state.setRecoveryPendingAttention("provider error (websocket closed)");
    state.onRecoverySessionCompact();
    assert.equal(state.counters.transientAttempts, 5);
    assert.deepEqual(state.attention, {
      kind: "pending",
      reason: "provider error (websocket closed)",
    });

    const nonRetryable = state.planRecoveryForAssistantError({
      role: "assistant",
      stopReason: "error",
      errorMessage: "invalid tool call state: malformed function arguments",
    });
    assert.equal(nonRetryable.type, "pause");
    assert.match(nonRetryable.reason, /non-retryable provider error/);

    const providerLimit = createGoalRecoveryMachine();
    const limitAction = providerLimit.planRecoveryForAssistantError({
      role: "assistant",
      stopReason: "error",
      errorMessage: "insufficient_quota 429",
    });
    assert.equal(limitAction.type, "pause");
    assert.equal(limitAction.reason, "non-retryable provider error (insufficient_quota 429)");
    assert.equal(providerLimit.counters.transientAttempts, 0);
  },
);

function assertRecoveryPhase(
  state: GoalRecoveryMachineState,
  expectedKind: RecoveryPhase["kind"],
  expected: { blocks: boolean; needsUserStart: boolean },
): void {
  assert.equal(state.phase.kind, expectedKind);
  assert.equal(recoveryPhaseBlocksContinuation(state.phase), expected.blocks);
  assert.equal(recoveryPhaseNeedsUserStartTurn(state.phase), expected.needsUserStart);
}

nodeTest(
  "host overflow recovery phases preserve user-reset requirement across machine resets and persistence sync",
  () => {
    const state = createGoalRecoveryMachine();
    assertRecoveryPhase(state, "idle", { blocks: false, needsUserStart: false });

    const begun = state.beginHostOverflowRecovery();
    assert.deepEqual(begun.attention, {
      kind: "pending",
      reason: HOST_OVERFLOW_RECOVERY_REASON,
    });
    assert.equal(begun.persistHostOverflowCapReset, true);
    assertRecoveryPhase(state, "hostOverflowRecoveringNeedsUserStart", {
      blocks: true,
      needsUserStart: true,
    });

    // Clearing persistence keeps active host overflow recovery without requiring user reset.
    assert.equal(state.applyHostOverflowUserResetPersistence(false), true);
    assertRecoveryPhase(state, "hostOverflowRecovering", {
      blocks: true,
      needsUserStart: false,
    });

    // Resetting the machine clears active recovery while keeping a required user reset intact.
    assert.equal(state.requireHostOverflowUserReset(), true);
    assertRecoveryPhase(state, "hostOverflowRecoveringNeedsUserStart", {
      blocks: true,
      needsUserStart: true,
    });
    state.resetRecoveryMachine();
    assert.equal(state.attention, null);
    assertRecoveryPhase(state, "hostOverflowNeedsUserStart", {
      blocks: true,
      needsUserStart: true,
    });

    // Re-requiring or re-beginning when user reset is already persisted does not append again.
    assert.equal(state.requireHostOverflowUserReset(), false);
    const reBegun = state.beginHostOverflowRecovery();
    assert.equal(reBegun.persistHostOverflowCapReset, false);
    assertRecoveryPhase(state, "hostOverflowRecoveringNeedsUserStart", {
      blocks: true,
      needsUserStart: true,
    });
  },
);
