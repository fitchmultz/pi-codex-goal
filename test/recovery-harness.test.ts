import assert from "node:assert/strict";
import { mock, test as nodeTest } from "node:test";

import { isContextOverflow } from "@earendil-works/pi-ai";

import { formatFooterStatus } from "../src/format.ts";
import {
  createRecoveryPausedAttention,
  createRecoveryPendingAttention,
  HOST_OVERFLOW_RECOVERY_REASON,
} from "../src/recovery.ts";
import {
  assistantMessage,
  createRuntimeHarness,
  emitHostSessionCompact,
  emitMessageEnd,
  emitPersistentAssistantError,
  emitSilentContextOverflow,
  flushContinuationScheduler,
  queuedCustomMessage,
  sessionBeforeCompactEvent,
  sessionCompactEvent,
} from "./support/runtime-harness.ts";
import { givenOverflowPausedGoal } from "./support/scenarios.ts";

function agentStartEvent(): object {
  return { type: "agent_start" };
}

nodeTest(
  "non-retryable and terminal provider-limit errors pause immediately without cancelling compaction",
  async () => {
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
  "retryable transient and upstream buffer errors stay active with pending recovery across threshold compaction",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    harness.clearSentMessages();

    for (const [attempt, error] of [
      "HTTP 500 internal server error",
      "HTTP 502 bad gateway",
      "HTTP 503 service unavailable",
      "HTTP 504 gateway timeout",
      "exceeded request buffer limit while retrying upstream",
      "websocket closed",
      "websocket closed",
    ].entries()) {
      await emitPersistentAssistantError(harness, attempt, error);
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

nodeTest(
  "turn_end provider errors defer recovery to agent_end without hidden continuation",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    harness.clearSentMessages();

    const errorMessage = assistantMessage("error", { input: 1, output: 1 }, "websocket closed");
    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: errorMessage,
      toolResults: [],
    });
    assert.equal(harness.sentMessages.length, 0);

    await harness.emit("agent_end", {
      type: "agent_end",
      messages: [errorMessage],
    });
    assert.equal(harness.sentMessages.length, 0);
    assert.equal(harness.snapshot().goal?.status, "active");
  },
);

nodeTest(
  "host overflow session compaction suppresses extension continuation before host retry and shows pending recovery",
  async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const harness = await createRuntimeHarness();
      await harness.runCommand("ship it");
      const goal = harness.snapshot().goal;
      assert.ok(goal);
      const queued = harness.sentMessages[0];
      assert.ok(queued);
      const queuedMessage = queuedCustomMessage(queued);
      harness.clearSentMessages();
      harness.footerStatuses.length = 0;

      const errorMessage = assistantMessage(
        "error",
        { input: 30, output: 12 },
        "context_length_exceeded",
      );
      await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
      await harness.emit("message_start", { type: "message_start", message: queuedMessage });
      await emitMessageEnd(harness, queuedMessage);
      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex: 0,
        message: errorMessage,
        toolResults: [],
      });
      await harness.emit("agent_end", { type: "agent_end", messages: [errorMessage] });

      assert.equal(harness.sentMessages.length, 0);
      assert.equal(
        harness.footerStatuses.at(-1),
        formatFooterStatus(goal, createRecoveryPendingAttention(HOST_OVERFLOW_RECOVERY_REASON)),
      );

      await harness.emit(
        "session_compact",
        sessionCompactEvent({ reason: "overflow", willRetry: true }),
      );
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);

      await harness.emit("agent_start", agentStartEvent());
      flushContinuationScheduler();

      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);
    } finally {
      mock.timers.reset();
    }
  },
);

nodeTest("host overflow compaction fallback does not duplicate a host retry turn", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    harness.clearSentMessages();

    await emitPersistentAssistantError(
      harness,
      0,
      'Codex error: {"error":{"code":"context_length_exceeded"}}',
    );
    await emitHostSessionCompact(harness);
    await harness.emit("turn_start", { type: "turn_start", turnIndex: 1, timestamp: 2 });

    flushContinuationScheduler();

    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.sentMessages.length, 0);
  } finally {
    mock.timers.reset();
  }
});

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
    async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      try {
        const harness = await createRuntimeHarness();
        await harness.runCommand("ship it");
        harness.clearSentMessages();

        await emitPersistentAssistantError(harness, 0, errorMessage);
        await emitHostSessionCompact(harness, { willRetry });

        assert.equal(harness.snapshot().goal?.status, "active");
        assert.equal(harness.sentMessages.length, 0);

        flushContinuationScheduler();

        const goal = harness.snapshot().goal;
        assert.equal(goal?.status, "paused");
        assert.equal(harness.sentMessages.length, 0);
        assert.match(harness.footerStatuses.at(-1) ?? "", /genuine user message/);
      } finally {
        mock.timers.reset();
      }
    },
  );
}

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
    assert.equal(isContextOverflow(errorMessage), true);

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

    await harness.emit("agent_start", agentStartEvent());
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
  "repeated context overflow errors pause across session_compact and show recoverable footer status",
  async () => {
    const { harness, goal } = await givenOverflowPausedGoal("ship it");
    assert.equal(harness.snapshot().goal?.status, "paused");
    assert.equal(
      harness.footerStatuses.at(-1),
      formatFooterStatus(
        { ...goal, status: "paused" },
        createRecoveryPausedAttention(
          "context window recovery failed after repeated compaction attempts",
        ),
      ),
    );

    const dynamic = await createRuntimeHarness();
    await dynamic.runCommand("ship it");
    dynamic.clearSentMessages();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await emitPersistentAssistantError(
        dynamic,
        attempt,
        `prompt is too long: ${(attempt + 1) * 100_000} tokens > 200000 maximum`,
      );
      await dynamic.emit(
        "session_compact",
        sessionCompactEvent({ reason: "overflow", willRetry: true }),
      );
      if (dynamic.snapshot().goal?.status === "active") {
        await dynamic.emit("agent_start", agentStartEvent());
      }
    }
    assert.equal(dynamic.snapshot().goal?.status, "paused");
    assert.equal(dynamic.sentMessages.length, 0);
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

for (const errorMessage of ["websocket closed", "context_length_exceeded"] as const) {
  nodeTest(`/goal pause after pending ${errorMessage} clears recovery attention`, async () => {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    harness.clearSentMessages();
    harness.footerStatuses.length = 0;

    await emitPersistentAssistantError(harness, 0, errorMessage);
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.match(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);

    await harness.runCommand("pause");
    assert.equal(harness.snapshot().goal?.status, "paused");
    assert.equal(harness.footerStatuses.at(-1), formatFooterStatus(harness.snapshot().goal));
    assert.doesNotMatch(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);
  });
}
