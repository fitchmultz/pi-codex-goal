import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import { isRecord } from "../src/validation.ts";
import {
  assistantMessage,
  createRuntimeHarness,
  emitProviderContext,
  emitQueuedTurnThroughContext,
  goalUserContextMessage,
  queuedCustomMessage,
  sessionBeforeCompactEvent,
  sessionCompactEvent,
  sessionShutdownEvent,
} from "./support/runtime-harness.ts";

nodeTest("late stale turn_end after the next current follow-up starts is ignored", async () => {
  const originalNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    const harness = await createRuntimeHarness();
    await harness.runCommand("old goal");
    const oldQueued = harness.sentMessages[0];
    assert.ok(oldQueued);
    const oldMessage = queuedCustomMessage(oldQueued, 1);

    await harness.runCommand("new goal");
    const currentQueued = harness.sentMessages.at(-1);
    assert.ok(currentQueued);
    const currentMessage = queuedCustomMessage(currentQueued, 2);
    const replacement = harness.snapshot().goal;
    assert.equal(replacement?.objective, "new goal");
    harness.clearSentMessages();

    await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
    assert.equal(harness.abortCount, 1);

    now = 3_000;
    await emitQueuedTurnThroughContext(harness, [currentMessage], 1);

    now = 4_000;
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: assistantMessage("aborted", { input: 20, output: 5 }),
      toolResults: [],
    });
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
    assert.equal(harness.sentMessages.length, 0);

    now = 5_000;
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 1,
      message: assistantMessage("stop", { input: 30, output: 12 }),
      toolResults: [],
    });

    const goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "active");
    assert.equal(goal.usage.tokensUsed, 42);
    assert.equal(goal.usage.activeSeconds, 2);
    assert.equal(harness.sentMessages.length, 1);
    assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
      kind: "continuation",
      goalId: replacement.goalId,
    });
  } finally {
    Date.now = originalNow;
  }
});

for (const stopReason of ["aborted", "stop"] as const) {
  nodeTest(
    `late stale turn_end and agent_end with ${stopReason} before next current context event are ignored`,
    async () => {
      const originalNow = Date.now;
      let now = 1_000;
      Date.now = () => now;
      try {
        const harness = await createRuntimeHarness();
        await harness.runCommand("old goal");
        const oldQueued = harness.sentMessages[0];
        assert.ok(oldQueued);
        const oldMessage = queuedCustomMessage(oldQueued, 1);
        const oldGoalId = harness.snapshot().goal?.goalId;
        assert.ok(oldGoalId !== undefined && oldGoalId.length > 0);

        await harness.runCommand("new goal");
        const currentQueued = harness.sentMessages.at(-1);
        assert.ok(currentQueued);
        const currentMessage = queuedCustomMessage(currentQueued, 2);
        const replacement = harness.snapshot().goal;
        assert.equal(replacement?.objective, "new goal");
        harness.clearSentMessages();

        await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
        assert.equal(harness.abortCount, 1);

        now = 3_000;
        await harness.emit("turn_start", { type: "turn_start", turnIndex: 1, timestamp: 4 });
        await harness.emit("message_start", { type: "message_start", message: currentMessage });
        await harness.emit("message_end", { type: "message_end", message: currentMessage });

        now = 4_000;
        await harness.emit("turn_end", {
          type: "turn_end",
          turnIndex: 0,
          message: assistantMessage(stopReason, { input: 20, output: 5 }),
          toolResults: [],
        });
        await harness.emit("agent_end", {
          type: "agent_end",
          messages: [
            {
              role: "custom",
              customType: CUSTOM_ENTRY_TYPE,
              details: { kind: "continuation", goalId: oldGoalId },
            },
            assistantMessage(stopReason, { input: 20, output: 5 }),
          ],
        });
        assert.equal(harness.snapshot().goal?.status, "active");
        assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
        assert.equal(harness.sentMessages.length, 0);

        await emitProviderContext(harness, [currentMessage]);

        now = 5_000;
        await harness.emit("turn_end", {
          type: "turn_end",
          turnIndex: 1,
          message: assistantMessage("stop", { input: 30, output: 12 }),
          toolResults: [],
        });

        const goal = harness.snapshot().goal;
        assert.equal(goal?.goalId, replacement.goalId);
        assert.equal(goal.status, "active");
        assert.equal(goal.usage.tokensUsed, 42);
        assert.equal(goal.usage.activeSeconds, 2);
        assert.equal(harness.sentMessages.length, 1);
        assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
          kind: "continuation",
          goalId: replacement.goalId,
        });
      } finally {
        Date.now = originalNow;
      }
    },
  );
}

for (const stopReason of ["aborted", "stop", "error"] as const) {
  nodeTest(
    `late id-less stale agent_end with ${stopReason} after abort release is ignored`,
    async () => {
      const originalNow = Date.now;
      let now = 1_000;
      Date.now = () => now;
      try {
        const harness = await createRuntimeHarness();
        await harness.runCommand("old goal");
        const oldQueued = harness.sentMessages[0];
        assert.ok(oldQueued);
        const oldMessage = queuedCustomMessage(oldQueued, 1);

        await harness.runCommand("new goal");
        const currentQueued = harness.sentMessages.at(-1);
        assert.ok(currentQueued);
        const currentMessage = queuedCustomMessage(currentQueued, 2);
        const replacement = harness.snapshot().goal;
        assert.equal(replacement?.objective, "new goal");
        harness.clearSentMessages();

        await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
        assert.equal(harness.abortCount, 1);

        now = 3_000;
        await harness.emit("turn_start", { type: "turn_start", turnIndex: 1, timestamp: 4 });
        await harness.emit("message_start", { type: "message_start", message: currentMessage });
        await harness.emit("message_end", { type: "message_end", message: currentMessage });

        now = 4_000;
        await harness.emit("turn_end", {
          type: "turn_end",
          turnIndex: 0,
          message: assistantMessage(stopReason, { input: 20, output: 5 }),
          toolResults: [],
        });
        now = 4_500;
        await harness.emit("agent_end", {
          type: "agent_end",
          messages: [assistantMessage(stopReason, { input: 20, output: 5 })],
        });
        assert.equal(harness.snapshot().goal?.status, "active");
        assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
        assert.equal(harness.sentMessages.length, 0);

        await emitProviderContext(harness, [currentMessage]);

        now = 5_000;
        await harness.emit("turn_end", {
          type: "turn_end",
          turnIndex: 1,
          message: assistantMessage("stop", { input: 30, output: 12 }),
          toolResults: [],
        });

        const goal = harness.snapshot().goal;
        assert.equal(goal?.goalId, replacement.goalId);
        assert.equal(goal.status, "active");
        assert.equal(goal.usage.tokensUsed, 42);
        assert.equal(goal.usage.activeSeconds, 2);
        assert.equal(harness.sentMessages.length, 1);
        assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
          kind: "continuation",
          goalId: replacement.goalId,
        });
      } finally {
        Date.now = originalNow;
      }
    },
  );
}

nodeTest(
  "current id-less agent_end error after stale abort release and current context is not swallowed",
  async () => {
    const originalNow = Date.now;
    let now = 1_000;
    Date.now = () => now;
    try {
      const harness = await createRuntimeHarness();
      await harness.runCommand("old goal");
      const oldQueued = harness.sentMessages[0];
      assert.ok(oldQueued);
      const oldMessage = queuedCustomMessage(oldQueued, 1);

      await harness.runCommand("new goal");
      const currentQueued = harness.sentMessages.at(-1);
      assert.ok(currentQueued);
      const currentMessage = queuedCustomMessage(currentQueued, 2);
      const replacement = harness.snapshot().goal;
      assert.equal(replacement?.objective, "new goal");
      harness.clearSentMessages();
      harness.footerStatuses.length = 0;

      await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
      assert.equal(harness.abortCount, 1);

      now = 3_000;
      await emitQueuedTurnThroughContext(harness, [currentMessage], 1);

      now = 5_000;
      const errorMessage = assistantMessage("error", { input: 30, output: 12 }, "websocket closed");
      await harness.emit("turn_start", { type: "turn_start", turnIndex: 1, timestamp: 5 });
      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex: 1,
        message: errorMessage,
        toolResults: [],
      });
      await harness.emit("agent_end", {
        type: "agent_end",
        messages: [errorMessage],
      });

      assert.equal(harness.snapshot().goal?.goalId, replacement.goalId);
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);

      now = 6_000;
      await harness.emit("session_shutdown", sessionShutdownEvent());

      const goal = harness.snapshot().goal;
      assert.equal(goal?.goalId, replacement.goalId);
      assert.equal(goal.status, "paused");
      assert.match(harness.footerStatuses.at(-1) ?? "", /websocket closed/);
    } finally {
      Date.now = originalNow;
    }
  },
);

nodeTest("current follow-up abort is not swallowed by a pending late stale turn_end", async () => {
  const originalNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    const harness = await createRuntimeHarness();
    await harness.runCommand("old goal");
    const oldQueued = harness.sentMessages[0];
    assert.ok(oldQueued);
    const oldMessage = queuedCustomMessage(oldQueued, 1);

    await harness.runCommand("new goal");
    const currentQueued = harness.sentMessages.at(-1);
    assert.ok(currentQueued);
    const currentMessage = queuedCustomMessage(currentQueued, 2);
    const replacement = harness.snapshot().goal;
    assert.equal(replacement?.objective, "new goal");
    harness.clearSentMessages();

    await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
    assert.equal(harness.abortCount, 1);

    now = 3_000;
    await emitQueuedTurnThroughContext(harness, [currentMessage], 1);
    now = 5_000;
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 1,
      message: assistantMessage("aborted", { input: 30, output: 12 }),
      toolResults: [],
    });

    let goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "paused");
    assert.equal(goal.usage.tokensUsed, 42);
    assert.equal(goal.usage.activeSeconds, 2);
    assert.equal(harness.sentMessages.length, 0);

    now = 6_000;
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: assistantMessage("aborted", { input: 20, output: 5 }),
      toolResults: [],
    });

    goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "paused");
    assert.equal(goal.usage.tokensUsed, 42);
    assert.equal(goal.usage.activeSeconds, 2);
  } finally {
    Date.now = originalNow;
  }
});

nodeTest("older id-less agent_end during active abort does not finish newer abort", async () => {
  const originalNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    const harness = await createRuntimeHarness();
    await harness.runCommand("goal A");
    const queuedA = harness.sentMessages[0];
    assert.ok(queuedA);
    const messageA = queuedCustomMessage(queuedA, 1);

    await harness.runCommand("goal B");
    const queuedB = harness.sentMessages.at(-1);
    assert.ok(queuedB);
    const messageB = queuedCustomMessage(queuedB, 2);
    const goalBId = harness.snapshot().goal?.goalId;
    assert.ok(goalBId !== undefined && goalBId.length > 0);

    await harness.runCommand("goal C");
    const replacement = harness.snapshot().goal;
    assert.equal(replacement?.objective, "goal C");
    harness.clearSentMessages();

    await emitQueuedTurnThroughContext(harness, [messageA], 0);
    assert.equal(harness.abortCount, 1);

    await emitQueuedTurnThroughContext(harness, [messageB], 1);
    assert.equal(harness.abortCount, 2);

    now = 4_000;
    await harness.emit("agent_end", {
      type: "agent_end",
      messages: [assistantMessage("error", { input: 20, output: 5 })],
    });
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
    assert.equal(harness.sentMessages.length, 0);

    now = 5_000;
    await harness.emit("agent_end", {
      type: "agent_end",
      messages: [
        {
          role: "custom",
          customType: CUSTOM_ENTRY_TYPE,
          details: { kind: "continuation", goalId: goalBId },
        },
        assistantMessage("aborted", { input: 12, output: 3 }),
      ],
    });

    const goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "active");
    assert.equal(goal.usage.tokensUsed, 0);
    assert.equal(harness.sentMessages.length, 0);
  } finally {
    Date.now = originalNow;
  }
});

nodeTest(
  "duplicate same-goal stale aborts keep replacement active through single and batched agent_end terminals",
  async () => {
    const originalNow = Date.now;
    let now = 1_000;
    Date.now = () => now;
    try {
      const harness = await createRuntimeHarness();
      await harness.runCommand("goal A");
      const queuedA = harness.sentMessages[0];
      assert.ok(queuedA);
      const messageA = queuedCustomMessage(queuedA, 1);
      const goalAId = harness.snapshot().goal?.goalId;
      assert.ok(goalAId !== undefined && goalAId.length > 0);

      await harness.runCommand("goal B");
      const replacement = harness.snapshot().goal;
      assert.equal(replacement?.objective, "goal B");
      harness.clearSentMessages();

      await emitQueuedTurnThroughContext(harness, [messageA], 0);
      assert.equal(harness.abortCount, 1);

      await emitQueuedTurnThroughContext(harness, [messageA, messageA], 1);
      assert.equal(harness.abortCount, 2);

      const staleGoalContinuation = {
        role: "custom" as const,
        customType: CUSTOM_ENTRY_TYPE,
        details: { kind: "continuation" as const, goalId: goalAId },
      };

      now = 4_000;
      await harness.emit("agent_end", {
        type: "agent_end",
        messages: [
          staleGoalContinuation,
          { ...staleGoalContinuation },
          assistantMessage("aborted", { input: 20, output: 5 }),
        ],
      });
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
      assert.equal(harness.sentMessages.length, 0);

      now = 5_000;
      await harness.emit("agent_end", {
        type: "agent_end",
        messages: [staleGoalContinuation, assistantMessage("aborted", { input: 12, output: 3 })],
      });

      const goal = harness.snapshot().goal;
      assert.equal(goal?.goalId, replacement.goalId);
      assert.equal(goal.status, "active");
      assert.equal(goal.usage.tokensUsed, 0);
      assert.equal(harness.sentMessages.length, 0);
    } finally {
      Date.now = originalNow;
    }
  },
);

nodeTest(
  "back-to-back stale aborts consume late first-turn terminals without pausing replacement goal",
  async () => {
    const originalNow = Date.now;
    let now = 1_000;
    Date.now = () => now;
    try {
      const harness = await createRuntimeHarness();
      await harness.runCommand("goal A");
      const queuedA = harness.sentMessages[0];
      assert.ok(queuedA);
      const messageA = queuedCustomMessage(queuedA, 1);
      const goalAId = harness.snapshot().goal?.goalId;
      assert.ok(goalAId !== undefined && goalAId.length > 0);

      await harness.runCommand("goal B");
      const queuedB = harness.sentMessages.at(-1);
      assert.ok(queuedB);
      const messageB = queuedCustomMessage(queuedB, 2);
      const goalBId = harness.snapshot().goal?.goalId;
      assert.ok(goalBId !== undefined && goalBId.length > 0);

      await harness.runCommand("goal C");
      const replacement = harness.snapshot().goal;
      assert.equal(replacement?.objective, "goal C");
      harness.clearSentMessages();

      await emitQueuedTurnThroughContext(harness, [messageA], 0);
      assert.equal(harness.abortCount, 1);

      await emitQueuedTurnThroughContext(harness, [messageB], 1);
      assert.equal(harness.abortCount, 2);

      now = 4_000;
      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex: 0,
        message: assistantMessage("aborted", { input: 20, output: 5 }),
        toolResults: [],
      });
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);

      now = 5_000;
      await harness.emit("agent_end", {
        type: "agent_end",
        messages: [
          {
            role: "custom",
            customType: CUSTOM_ENTRY_TYPE,
            details: { kind: "continuation", goalId: goalAId },
          },
          assistantMessage("aborted", { input: 20, output: 5 }),
        ],
      });
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);

      now = 6_000;
      await harness.emit("agent_end", {
        type: "agent_end",
        messages: [
          {
            role: "custom",
            customType: CUSTOM_ENTRY_TYPE,
            details: { kind: "continuation", goalId: goalBId },
          },
          assistantMessage("aborted", { input: 12, output: 3 }),
        ],
      });

      const goal = harness.snapshot().goal;
      assert.equal(goal?.goalId, replacement.goalId);
      assert.equal(goal.status, "active");
      assert.equal(goal.usage.tokensUsed, 0);
      assert.equal(harness.sentMessages.length, 0);
    } finally {
      Date.now = originalNow;
    }
  },
);

for (const stopReason of ["aborted", "stop"] as const) {
  nodeTest(
    `combined older and active agent_end with ${stopReason} clears aborting continuation block`,
    async () => {
      const originalNow = Date.now;
      let now = 1_000;
      Date.now = () => now;
      try {
        const harness = await createRuntimeHarness();
        await harness.runCommand("goal A");
        const queuedA = harness.sentMessages[0];
        assert.ok(queuedA);
        const messageA = queuedCustomMessage(queuedA, 1);
        const goalAId = harness.snapshot().goal?.goalId;
        assert.ok(goalAId !== undefined && goalAId.length > 0);

        await harness.runCommand("goal B");
        const queuedB = harness.sentMessages.at(-1);
        assert.ok(queuedB);
        const messageB = queuedCustomMessage(queuedB, 2);
        const goalBId = harness.snapshot().goal?.goalId;
        assert.ok(goalBId !== undefined && goalBId.length > 0);

        await harness.runCommand("goal C");
        const replacement = harness.snapshot().goal;
        assert.equal(replacement?.objective, "goal C");
        harness.clearSentMessages();

        await emitQueuedTurnThroughContext(harness, [messageA], 0);
        assert.equal(harness.abortCount, 1);

        await emitQueuedTurnThroughContext(harness, [messageB], 1);
        assert.equal(harness.abortCount, 2);

        now = 4_000;
        await harness.emit("agent_end", {
          type: "agent_end",
          messages: [
            {
              role: "custom",
              customType: CUSTOM_ENTRY_TYPE,
              details: { kind: "continuation", goalId: goalAId },
            },
            {
              role: "custom",
              customType: CUSTOM_ENTRY_TYPE,
              details: { kind: "continuation", goalId: goalBId },
            },
            assistantMessage(stopReason, { input: 20, output: 5 }),
          ],
        });

        const goal = harness.snapshot().goal;
        assert.equal(goal?.goalId, replacement.goalId);
        assert.equal(goal.status, "active");
        assert.equal(goal.usage.tokensUsed, 0);
        assert.equal(harness.sentMessages.length, 0);
      } finally {
        Date.now = originalNow;
      }
    },
  );
}

nodeTest(
  "compaction between stale context abort and cleanup does not persist, account, or requeue",
  async () => {
    const originalNow = Date.now;
    let now = 1_000;
    Date.now = () => now;
    try {
      const harness = await createRuntimeHarness();
      await harness.runCommand("old goal");
      const oldQueued = harness.sentMessages[0];
      assert.ok(oldQueued);
      const oldMessage = queuedCustomMessage(oldQueued, 1);

      await harness.runCommand("clear");
      await harness.runTool("create_goal", { objective: "new goal" });
      const replacement = harness.snapshot().goal;
      assert.equal(replacement?.objective, "new goal");
      const entryCountBeforeCompaction = harness.entries.length;
      harness.clearSentMessages();

      await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
      assert.equal(harness.abortCount, 1);

      now = 5_000;
      await harness.emit("session_before_compact", sessionBeforeCompactEvent());
      await harness.emit("session_compact", sessionCompactEvent());

      assert.equal(harness.entries.length, entryCountBeforeCompaction);
      assert.equal(harness.sentMessages.length, 0);
      assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
      assert.equal(harness.snapshot().goal?.usage.activeSeconds, 0);

      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex: 0,
        message: assistantMessage("aborted", { input: 20, output: 5 }),
        toolResults: [],
      });
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);

      const userMessage = goalUserContextMessage("continue now", 2);
      now = 6_000;
      await emitQueuedTurnThroughContext(harness, [userMessage], 1);
      now = 8_000;
      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex: 1,
        message: assistantMessage("stop", { input: 7, output: 3 }),
        toolResults: [],
      });

      const goal = harness.snapshot().goal;
      assert.equal(goal?.goalId, replacement.goalId);
      assert.equal(goal.status, "active");
      assert.equal(goal.usage.tokensUsed, 10);
      assert.equal(goal.usage.activeSeconds, 2);
      assert.equal(harness.sentMessages.length, 1);
      assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
        kind: "continuation",
        goalId: replacement.goalId,
      });
    } finally {
      Date.now = originalNow;
    }
  },
);

nodeTest(
  "mixed stale and current follow-up batch neutralizes stale work without aborting current goal",
  async () => {
    const harness = await createRuntimeHarness({ idle: false });
    await harness.runCommand("old goal");
    const oldQueued = harness.sentMessages[0];
    assert.ok(oldQueued);
    const oldMessage = queuedCustomMessage(oldQueued, 1);
    const oldGoalId = harness.snapshot().goal?.goalId;
    assert.ok(oldGoalId !== undefined && oldGoalId.length > 0);

    await harness.runCommand("new goal");
    const replacement = harness.snapshot().goal;
    assert.equal(replacement?.objective, "new goal");
    const currentQueued = harness.sentMessages.at(-1);
    assert.ok(currentQueued);
    const currentMessage = queuedCustomMessage(currentQueued, 2);
    harness.clearSentMessages();

    const currentDelivered = structuredClone(currentMessage);
    const contextResults = await emitQueuedTurnThroughContext(harness, [
      oldMessage,
      currentMessage,
    ]);

    assert.equal(harness.abortCount, 0);
    assert.equal(contextResults[0], undefined);
    assert.match(String(oldMessage.content), /queued Goal follow-up was cancelled/);
    assert.partialDeepStrictEqual(oldMessage.details, {
      kind: "stale_continuation",
      goalId: oldGoalId,
      lifecycle: "cancelled",
    });
    assert.ok(isRecord(currentDelivered.details));
    assert.deepEqual(currentMessage, {
      ...currentDelivered,
      details: { ...currentDelivered.details, lifecycle: "delivered" },
    });

    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: assistantMessage("stop", { input: 9, output: 1 }),
      toolResults: [],
    });
    await harness.emit("agent_end", {
      type: "agent_end",
      messages: [assistantMessage("stop", { input: 9, output: 1 })],
    });

    const goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "active");
    assert.equal(goal.usage.tokensUsed, 10);
    assert.equal(harness.sentMessages.length, 1);
    assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
      kind: "continuation",
      goalId: replacement.goalId,
    });
  },
);
