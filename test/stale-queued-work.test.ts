import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import { isRecord } from "../src/validation.ts";
import { userContentFromUnknown } from "./support/context-messages.ts";
import {
  assistantMessage,
  createRuntimeHarness,
  emitProviderContext,
  emitQueuedTurnThroughContext,
  goalCustomContextMessage,
  goalUserContextMessage,
  queuedCustomMessage,
  sessionShutdownEvent,
  userBeforeAgentStartEvent,
} from "./support/runtime-harness.ts";

nodeTest("stale queued continuation aborts if the goal became complete before launch", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  const queued = harness.sentMessages[0];
  assert.ok(queued);
  const queuedMessage = queuedCustomMessage(queued, 1);
  await harness.runTool("update_goal", { status: "complete" });
  const results = await harness.emit(
    "before_agent_start",
    userBeforeAgentStartEvent(
      String(userContentFromUnknown(queuedMessage.content)[0]?.text),
      "base prompt",
    ),
  );

  assert.equal(results[0], undefined);
  assert.equal(harness.abortCount, 0);

  const contextResults = await emitQueuedTurnThroughContext(harness, [queuedMessage]);
  assert.equal(contextResults[0], undefined);
  assert.partialDeepStrictEqual(queuedMessage.details, {
    kind: "stale_continuation",
    lifecycle: "cancelled",
  });

  assert.equal(harness.snapshot().goal?.status, "complete");
  assert.equal(harness.abortCount, 1);
});

nodeTest(
  "goal work delivered while active stays verbatim; work delivered after completion is cancelled",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    const queued = harness.sentMessages[0];
    assert.ok(queued);

    const answered = queuedCustomMessage(queued, 1);
    assert.deepEqual(await emitQueuedTurnThroughContext(harness, [answered]), [undefined]);
    const verbatim = structuredClone(answered);

    await harness.runTool("update_goal", { status: "complete" });
    assert.deepEqual(
      await emitProviderContext(harness, [
        answered,
        assistantMessage("stop", { input: 1, output: 1 }),
      ]),
      [undefined],
    );
    assert.deepEqual(answered, verbatim);

    const late = queuedCustomMessage(queued, 2);
    assert.deepEqual(await emitQueuedTurnThroughContext(harness, [late], 1), [undefined]);
    assert.equal(late.display, false);
    assert.equal(typeof late.content, "string");
    assert.match(String(late.content), /queued Goal follow-up was cancelled/);
    assert.partialDeepStrictEqual(late.details, {
      kind: "stale_continuation",
      goalId: harness.snapshot().goal?.goalId,
      lifecycle: "cancelled",
    });
  },
);

nodeTest(
  "delivery cancellation covers metadata-owned custom controls, not text-only controls or user messages",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    const queued = harness.sentMessages[0];
    assert.ok(queued);
    const queuedGoalId = harness.snapshot().goal?.goalId;
    assert.ok(queuedGoalId !== undefined && queuedGoalId.length > 0);
    const prompt = queued.message.content;
    if (typeof prompt !== "string") {
      assert.fail("Expected queued goal message content to be a string.");
    }

    const queuedUser = goalUserContextMessage(prompt, 1);
    await harness.runTool("update_goal", { status: "complete" });
    assert.ok(isRecord(queued.message.details));
    const staleMessages = [
      goalCustomContextMessage({
        content: "queued by details",
        details: { ...queued.message.details, kind: "continuation" },
        timestamp: 1,
      }),
      goalCustomContextMessage({
        content: "queued by details",
        details: { ...queued.message.details, kind: "command_start" },
        timestamp: 1,
      }),
      goalCustomContextMessage({
        content: "queued by details",
        details: { ...queued.message.details, kind: "command_resume" },
        timestamp: 1,
      }),
      goalCustomContextMessage({
        content: prompt,
        details: { kind: "other", goalId: queuedGoalId },
        timestamp: 1,
      }),
      queuedUser,
    ];

    const results = await emitQueuedTurnThroughContext(harness, staleMessages);
    assert.equal(results[0], undefined);
    for (const [index, message] of staleMessages.entries()) {
      if (index < 3) {
        assert.equal(
          typeof message.content,
          "string",
          `custom message ${index} should use string content`,
        );
        assert.match(String(message.content), /do not perform its work/);
        assert.partialDeepStrictEqual(message.details, {
          kind: "stale_continuation",
          goalId: queuedGoalId,
          lifecycle: "cancelled",
        });
      } else if (message.role === "custom") {
        assert.equal(message.content, prompt);
        assert.partialDeepStrictEqual(message.details, { kind: "other", goalId: queuedGoalId });
      } else {
        assert.deepEqual(message, goalUserContextMessage(prompt, 1));
      }
    }
  },
);

for (const terminalReason of ["aborted", "stop"] as const) {
  nodeTest(
    `stale custom queued work with ${terminalReason} terminal aborts without pausing, charging, or requeueing replacement goal`,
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
        const replacement = harness.snapshot().goal;
        assert.equal(replacement?.objective, "new goal");
        harness.clearSentMessages();

        await emitQueuedTurnThroughContext(harness, [oldMessage]);
        assert.equal(harness.abortCount, 1);

        await harness.emit("turn_end", {
          type: "turn_end",
          turnIndex: 0,
          message: assistantMessage(terminalReason, { input: 20, output: 5 }),
          toolResults: [],
        });
        await harness.emit("agent_end", {
          type: "agent_end",
          messages: [assistantMessage(terminalReason, { input: 20, output: 5 })],
        });

        now = 5_000;
        await harness.emit("session_shutdown", sessionShutdownEvent());

        const goal = harness.snapshot().goal;
        assert.equal(goal?.goalId, replacement.goalId);
        assert.equal(goal.status, "active");
        assert.equal(goal.usage.tokensUsed, 0);
        assert.equal(goal.usage.activeSeconds, 0);
        assert.equal(harness.sentMessages.length, 0);
      } finally {
        Date.now = originalNow;
      }
    },
  );
}

nodeTest(
  "stale custom abort without agent_end does not suppress the next current follow-up",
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

      now = 2_000;
      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex: 0,
        message: assistantMessage("aborted", { input: 20, output: 5 }),
        toolResults: [],
      });
      assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
      assert.equal(harness.sentMessages.length, 0);

      now = 3_000;
      await emitQueuedTurnThroughContext(harness, [currentMessage], 1);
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

nodeTest("goal follow-up guard resets when the queued prompt-based agent turn starts", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  assert.equal(harness.sentMessages.length, 1);
  const queued = harness.sentMessages[0];
  assert.ok(queued);
  const prompt = queued.message.content;
  if (typeof prompt !== "string") {
    assert.fail("Expected queued goal message content to be a string.");
  }
  harness.clearSentMessages();

  await harness.emit("before_agent_start", userBeforeAgentStartEvent(prompt));
  await harness.emit("agent_end", {
    type: "agent_end",
    messages: [assistantMessage("stop", { input: 30, output: 12 })],
  });

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "active");
  assert.equal(harness.sentMessages.length, 1);
  assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
    kind: "continuation",
    goalId: goal.goalId,
  });
});

nodeTest(
  "older multi-goal stale abort with active overlap keeps replacement active through both agent_end terminals",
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

      await emitQueuedTurnThroughContext(harness, [messageA, messageB], 0);
      assert.equal(harness.abortCount, 1);

      now = 3_000;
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
          assistantMessage("aborted", { input: 20, output: 5 }),
        ],
      });
      assert.equal(harness.snapshot().goal?.goalId, replacement.goalId);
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
  },
);

nodeTest(
  "back-to-back stale aborts unblock continuation when active id-less agent_end follows active turn_end without older terminal",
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

      await harness.runCommand("goal B");
      const queuedB = harness.sentMessages.at(-1);
      assert.ok(queuedB);
      const messageB = queuedCustomMessage(queuedB, 2);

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
        turnIndex: 1,
        message: assistantMessage("aborted", { input: 20, output: 5 }),
        toolResults: [],
      });
      assert.equal(harness.snapshot().goal?.goalId, replacement.goalId);
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);

      now = 5_000;
      await harness.emit("agent_end", {
        type: "agent_end",
        messages: [assistantMessage("error", { input: 12, output: 3 })],
      });
      assert.equal(harness.snapshot().goal?.goalId, replacement.goalId);
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);

      harness.clearSentMessages();
      await harness.emit("session_tree", { type: "session_tree" });

      const goal = harness.snapshot().goal;
      assert.equal(goal?.goalId, replacement.goalId);
      assert.equal(goal.status, "active");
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
  "same-goal stale abort unblocks continuation when active agent_end arrives after active turn_end without older terminal",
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
      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex: 1,
        message: assistantMessage("aborted", { input: 20, output: 5 }),
        toolResults: [],
      });
      assert.equal(harness.snapshot().goal?.goalId, replacement.goalId);
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);

      now = 5_000;
      await harness.emit("agent_end", {
        type: "agent_end",
        messages: [
          staleGoalContinuation,
          { ...staleGoalContinuation },
          assistantMessage("aborted", { input: 12, output: 3 }),
        ],
      });
      assert.equal(harness.snapshot().goal?.goalId, replacement.goalId);
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);

      harness.clearSentMessages();
      await harness.emit("session_tree", { type: "session_tree" });

      const goal = harness.snapshot().goal;
      assert.equal(goal?.goalId, replacement.goalId);
      assert.equal(goal.status, "active");
      assert.equal(harness.sentMessages.length, 1);
      assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
        kind: "continuation",
        goalId: replacement.goalId,
      });

      now = 6_000;
      await harness.emit("agent_end", {
        type: "agent_end",
        messages: [staleGoalContinuation, assistantMessage("aborted", { input: 8, output: 2 })],
      });
      assert.equal(harness.snapshot().goal?.goalId, replacement.goalId);
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 1);
    } finally {
      Date.now = originalNow;
    }
  },
);
