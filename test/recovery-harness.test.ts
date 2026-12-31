import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { formatFooterStatus } from "../src/format.ts";
import {
  createRecoveryPausedAttention,
  createRecoveryPendingAttention,
  HOST_OVERFLOW_RECOVERY_REASON,
} from "../src/recovery.ts";
import { CONTINUATION_RETRY_MS } from "../src/runtime-config.ts";
import {
  assistantMessage,
  createRuntimeHarness,
  emitHostSessionCompact,
  emitMessageEnd,
  emitPersistentAssistantError,
  emitSilentContextOverflow,
  queuedCustomMessage,
  sessionBeforeCompactEvent,
  sessionCompactEvent,
} from "./support/runtime-harness.ts";

nodeTest(
  "non-retryable and terminal provider-limit errors pause immediately without cancelling compaction",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    harness.clearSentMessages();

    await emitPersistentAssistantError(
      harness,
      0,
      "invalid tool call state: malformed function arguments",
    );

    assert.equal(harness.snapshot().goal?.status, "paused");
    assert.equal(harness.sentMessages.length, 0);
    assert.equal(
      harness.footerStatuses.at(-1),
      formatFooterStatus(
        harness.snapshot().goal,
        createRecoveryPausedAttention(
          "non-retryable provider error (invalid tool call state: malformed function arguments)",
        ),
      ),
    );
    const compaction = await harness.emit("session_before_compact", sessionBeforeCompactEvent());
    assert.notDeepEqual(compaction[0], { cancel: true });

    const quotaHarness = await createRuntimeHarness();
    await quotaHarness.runCommand("ship it");
    quotaHarness.clearSentMessages();
    await emitPersistentAssistantError(quotaHarness, 0, "insufficient_quota 429");
    assert.equal(quotaHarness.snapshot().goal?.status, "paused");
    assert.equal(quotaHarness.sentMessages.length, 0);
    assert.equal(
      quotaHarness.footerStatuses.at(-1),
      formatFooterStatus(
        quotaHarness.snapshot().goal,
        createRecoveryPausedAttention("non-retryable provider error (insufficient_quota 429)"),
        true,
      ),
    );
    assert.doesNotMatch(quotaHarness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);
  },
);

nodeTest(
  "transient errors defer recovery from turn_end to agent_end and keep pending recovery across threshold compaction",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    harness.clearSentMessages();
    harness.footerStatuses.length = 0;

    const firstError = assistantMessage("error", { input: 1, output: 1 }, "HTTP 503 unavailable");
    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: firstError,
      toolResults: [],
    });
    assert.equal(harness.sentMessages.length, 0);
    assert.doesNotMatch(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);

    await harness.emit("agent_end", { type: "agent_end", messages: [firstError] });
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.sentMessages.length, 0);
    assert.match(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);

    for (const [index, error] of [
      "exceeded request buffer limit while retrying upstream",
      "websocket closed",
      "websocket closed",
    ].entries()) {
      await emitPersistentAssistantError(harness, index + 1, error);
      assert.equal(harness.snapshot().goal?.status, "active");
    }

    await harness.emit(
      "session_compact",
      sessionCompactEvent({ reason: "threshold", summary: "threshold compact" }),
    );
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.sentMessages.length, 0);
    assert.equal(
      harness.footerStatuses.at(-1),
      formatFooterStatus(
        harness.snapshot().goal,
        createRecoveryPendingAttention("provider error (websocket closed)"),
      ),
    );
  },
);

for (const { label, errorMessage, willRetry, retryStartEvent } of [
  {
    label: "willRetry=true cancelled by agent_start",
    errorMessage: "context_length_exceeded",
    willRetry: true,
    retryStartEvent: { type: "agent_start" },
  },
  {
    label: "Codex-wrapped willRetry=false cancelled by turn_start",
    errorMessage: 'Codex error: {"error":{"code":"context_length_exceeded"}}',
    willRetry: false,
    retryStartEvent: { type: "turn_start", turnIndex: 1, timestamp: 2 },
  },
] as const) {
  nodeTest(
    `host overflow compaction suppresses extension continuation without duplicating a host retry (${label})`,
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const harness = await createRuntimeHarness();
      await harness.runCommand("ship it");
      const goal = harness.snapshot().goal;
      assert.ok(goal);
      const queued = harness.sentMessages[0];
      assert.ok(queued);
      const queuedMessage = queuedCustomMessage(queued);
      harness.clearSentMessages();
      harness.footerStatuses.length = 0;

      const error = assistantMessage("error", { input: 30, output: 12 }, errorMessage);
      await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
      await harness.emit("message_start", { type: "message_start", message: queuedMessage });
      await emitMessageEnd(harness, queuedMessage);
      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex: 0,
        message: error,
        toolResults: [],
      });
      await harness.emit("agent_end", { type: "agent_end", messages: [error] });

      assert.equal(harness.sentMessages.length, 0);
      assert.equal(
        harness.footerStatuses.at(-1),
        formatFooterStatus(goal, createRecoveryPendingAttention(HOST_OVERFLOW_RECOVERY_REASON)),
      );

      await emitHostSessionCompact(harness, { willRetry });
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);

      await harness.emit(retryStartEvent.type, retryStartEvent);
      t.mock.timers.tick(CONTINUATION_RETRY_MS);

      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);
    },
  );
}

for (const { label, errorMessage, willRetry } of [
  { label: "plain, promised retry", errorMessage: "context_length_exceeded", willRetry: true },
  {
    label: "Codex-wrapped, no promised retry",
    errorMessage: 'Codex error: {"error":{"code":"context_length_exceeded"}}',
    willRetry: false,
  },
]) {
  nodeTest(
    `host overflow without a native retry pauses instead of manufacturing recovery (${label})`,
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const harness = await createRuntimeHarness();
      await harness.runCommand("ship it");
      harness.clearSentMessages();

      await emitPersistentAssistantError(harness, 0, errorMessage);
      await emitHostSessionCompact(harness, { willRetry });

      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);

      t.mock.timers.tick(CONTINUATION_RETRY_MS);

      assert.equal(harness.snapshot().goal?.status, "paused");
      assert.equal(harness.sentMessages.length, 0);
      assert.match(harness.footerStatuses.at(-1) ?? "", /genuine user message/);
    },
  );
}

nodeTest(
  "session_compact_failed pauses on overflow recovery failure and ignores non-overflow failures",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    harness.clearSentMessages();

    await harness.emit("session_compact_failed", {
      type: "session_compact_failed",
      reason: "threshold",
      errorMessage: "transient summarizer failure",
    });
    assert.equal(harness.snapshot().goal?.status, "active");

    await emitPersistentAssistantError(harness, 0, "context_length_exceeded");
    await harness.emit("session_compact_failed", {
      type: "session_compact_failed",
      reason: "overflow",
      errorMessage: "compaction failed",
    });

    assert.equal(harness.snapshot().goal?.status, "paused");
    assert.equal(harness.sentMessages.length, 0);
    assert.match(harness.footerStatuses.at(-1) ?? "", /genuine user message/);
    t.mock.timers.tick(CONTINUATION_RETRY_MS);
    assert.equal(harness.sentMessages.length, 0);
  },
);

for (const { label, errorMessage } of [
  {
    label: "generic",
    errorMessage: assistantMessage("error", { input: 30, output: 12 }, "context_length_exceeded"),
  },
  {
    label: "Cerebras bodyless",
    errorMessage: {
      ...assistantMessage("error", { input: 0, output: 0 }, "400 status code (no body)"),
      provider: "cerebras",
    },
  },
]) {
  nodeTest(`host overflow retry success resumes goal continuation (${label})`, async () => {
    const harness = await createRuntimeHarness({ contextWindow: 128_000 });
    await harness.runCommand("ship it");
    harness.clearSentMessages();

    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: errorMessage,
      toolResults: [],
    });
    await harness.emit("agent_end", { type: "agent_end", messages: [errorMessage] });
    await harness.emit(
      "session_compact",
      sessionCompactEvent({ reason: "overflow", willRetry: true }),
    );
    assert.equal(harness.sentMessages.length, 0);

    await harness.emit("agent_start", { type: "agent_start" });
    const success = assistantMessage("stop", { input: 1, output: 1 });
    harness.setIdle(false);
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 1,
      message: success,
      toolResults: [],
    });
    await harness.emit("agent_end", { type: "agent_end", messages: [success] });

    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.sentMessages.length, 1);
  });
}

nodeTest(
  "repeated context overflow errors with changing token counts pause across session_compact",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    harness.clearSentMessages();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await emitPersistentAssistantError(
        harness,
        attempt,
        `prompt is too long: ${(attempt + 1) * 100_000} tokens > 200000 maximum`,
      );
      await harness.emit(
        "session_compact",
        sessionCompactEvent({ reason: "overflow", willRetry: true }),
      );
      if (harness.snapshot().goal?.status === "active") {
        await harness.emit("agent_start", { type: "agent_start" });
      }
    }

    const goal = harness.snapshot().goal;
    assert.equal(goal?.status, "paused");
    assert.equal(harness.sentMessages.length, 0);
    assert.equal(
      harness.footerStatuses.at(-1),
      formatFooterStatus(
        goal,
        createRecoveryPausedAttention(
          "context window recovery failed after repeated compaction attempts",
        ),
      ),
    );
  },
);

for (const [kind, firstUsage, secondUsage] of [
  [
    "stop",
    { input: 130_000, output: 0, cacheRead: 0 },
    { input: 131_000, output: 0, cacheRead: 0 },
  ],
  [
    "length",
    { input: 127_000, output: 0, cacheRead: 1_000 },
    { input: 128_000, output: 0, cacheRead: 1_000 },
  ],
] as const) {
  nodeTest(
    `silent ${kind} overflow shows pending recovery, then pauses after repeated overflow without blocking manual compaction`,
    async () => {
      const harness = await createRuntimeHarness({ contextWindow: 128_000 });
      await harness.runCommand("ship it");
      const goal = harness.snapshot().goal;
      assert.ok(goal);
      harness.clearSentMessages();
      harness.footerStatuses.length = 0;

      await emitSilentContextOverflow(harness, 0, assistantMessage(kind, firstUsage));
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);
      assert.equal(
        harness.footerStatuses.at(-1),
        formatFooterStatus(goal, createRecoveryPendingAttention(HOST_OVERFLOW_RECOVERY_REASON)),
      );

      const firstCompaction = await harness.emit(
        "session_before_compact",
        sessionBeforeCompactEvent({ reason: "overflow" }),
      );
      assert.notDeepEqual(firstCompaction[0], { cancel: true });
      await emitHostSessionCompact(harness);
      assert.equal(harness.snapshot().goal?.status, "active");

      await emitSilentContextOverflow(harness, 1, assistantMessage(kind, secondUsage));
      assert.equal(harness.snapshot().goal?.status, "paused");
      assert.equal(harness.sentMessages.length, 0);
      assert.match(harness.footerStatuses.at(-1) ?? "", /Goal needs attention/);

      const manualCompaction = await harness.emit(
        "session_before_compact",
        sessionBeforeCompactEvent(),
      );
      assert.notDeepEqual(manualCompaction[0], { cancel: true });
    },
  );
}
