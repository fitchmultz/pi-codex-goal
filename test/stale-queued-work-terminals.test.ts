import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import {
  assistantMessage,
  createRuntimeHarness,
  emitMessageEnd,
  emitProviderContext,
  emitQueuedTurnThroughContext,
  sessionShutdownEvent,
} from "./support/runtime-harness.ts";
import {
  assertContinuationQueued,
  emitAgentEnd,
  emitTurnEnd,
  setupReplacedGoal,
} from "./support/stale-queued-work.ts";

nodeTest(
  "missing stale agent_end does not suppress accounting or continuation for the next current follow-up",
  async (t) => {
    const harness = await createRuntimeHarness();
    t.mock.timers.enable({ apis: ["Date"], now: 1_000 });

    const {
      messages: [oldMessage, currentMessage],
      replacement,
    } = await setupReplacedGoal(harness, ["old goal", "new goal"]);
    assert.ok(oldMessage && currentMessage);

    await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
    assert.equal(harness.abortCount, 1);

    t.mock.timers.setTime(2_000);
    await emitTurnEnd(harness, 0, assistantMessage("aborted", { input: 20, output: 5 }));
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
    assert.equal(harness.sentMessages.length, 0);

    t.mock.timers.setTime(3_000);
    await emitQueuedTurnThroughContext(harness, [currentMessage], 1);
    t.mock.timers.setTime(5_000);
    await emitTurnEnd(harness, 1, assistantMessage("stop", { input: 30, output: 12 }));

    const goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "active");
    assert.equal(goal.usage.tokensUsed, 42);
    assert.equal(goal.usage.activeSeconds, 2);
    assertContinuationQueued(harness, replacement.goalId);
  },
);

nodeTest(
  "user input releases stale abort so late stale turn_end is ignored without disrupting current accounting",
  async (t) => {
    const harness = await createRuntimeHarness();
    t.mock.timers.enable({ apis: ["Date"], now: 1_000 });

    const {
      messages: [oldMessage, currentMessage],
      replacement,
    } = await setupReplacedGoal(harness, ["old goal", "new goal"]);
    assert.ok(oldMessage && currentMessage);

    await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
    assert.equal(harness.abortCount, 1);

    t.mock.timers.setTime(3_000);
    await harness.emit("input", { type: "input", text: "keep going", source: "interactive" });
    await emitQueuedTurnThroughContext(harness, [currentMessage], 1);

    t.mock.timers.setTime(4_000);
    await emitTurnEnd(harness, 0, assistantMessage("aborted", { input: 20, output: 5 }));
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
    assert.equal(harness.sentMessages.length, 0);

    t.mock.timers.setTime(5_000);
    await emitTurnEnd(harness, 1, assistantMessage("stop", { input: 30, output: 12 }));

    const goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "active");
    assert.equal(goal.usage.tokensUsed, 42);
    assert.equal(goal.usage.activeSeconds, 2);
    assertContinuationQueued(harness, replacement.goalId);
  },
);

nodeTest(
  "late id-less stale turn_end and agent_end before current context are ignored",
  async (t) => {
    const harness = await createRuntimeHarness();
    t.mock.timers.enable({ apis: ["Date"], now: 1_000 });

    const {
      messages: [oldMessage, currentMessage],
      replacement,
    } = await setupReplacedGoal(harness, ["old goal", "new goal"]);
    assert.ok(oldMessage && currentMessage);

    await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
    assert.equal(harness.abortCount, 1);

    t.mock.timers.setTime(3_000);
    await harness.emit("turn_start", { type: "turn_start", turnIndex: 1, timestamp: 4 });
    await harness.emit("message_start", { type: "message_start", message: currentMessage });
    await emitMessageEnd(harness, currentMessage);

    t.mock.timers.setTime(4_000);
    await emitTurnEnd(harness, 0, assistantMessage("aborted", { input: 20, output: 5 }));
    await emitAgentEnd(harness, [assistantMessage("error", { input: 20, output: 5 })]);
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
    assert.equal(harness.sentMessages.length, 0);

    await emitProviderContext(harness, [currentMessage]);

    t.mock.timers.setTime(5_000);
    await emitTurnEnd(harness, 1, assistantMessage("stop", { input: 30, output: 12 }));

    const goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "active");
    assert.equal(goal.usage.tokensUsed, 42);
    assert.equal(goal.usage.activeSeconds, 2);
    assertContinuationQueued(harness, replacement.goalId);
  },
);

nodeTest(
  "after current context, genuine id-less error is preserved while late delivery-bearing stale agent_end is still ignored",
  async (t) => {
    const harness = await createRuntimeHarness();
    t.mock.timers.enable({ apis: ["Date"], now: 1_000 });

    const {
      messages: [oldMessage, currentMessage],
      replacement,
    } = await setupReplacedGoal(harness, ["old goal", "new goal"]);
    assert.ok(oldMessage && currentMessage);
    harness.footerStatuses.length = 0;

    await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
    assert.equal(harness.abortCount, 1);

    t.mock.timers.setTime(3_000);
    await emitQueuedTurnThroughContext(harness, [currentMessage], 1);

    // Current context disabled anonymous stale matching while oldMessage's delivery obligation is still pending.
    t.mock.timers.setTime(5_000);
    const errorMessage = assistantMessage("error", { input: 30, output: 12 }, "websocket closed");
    await emitTurnEnd(harness, 1, errorMessage);
    await emitAgentEnd(harness, [errorMessage]);
    assert.equal(harness.snapshot().goal?.goalId, replacement.goalId);
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 42);
    assert.equal(harness.sentMessages.length, 0);

    // Late delivery-bearing stale agent_end still matches oldMessage by deliveryId without pausing or charging.
    await emitAgentEnd(harness, [
      oldMessage,
      assistantMessage("aborted", { input: 20, output: 5 }),
    ]);
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 42);

    t.mock.timers.setTime(6_000);
    await harness.emit("session_shutdown", sessionShutdownEvent());

    const goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "paused");
    assert.equal(goal.usage.tokensUsed, 42);
    assert.match(harness.footerStatuses.at(-1) ?? "", /websocket closed/);
  },
);

nodeTest("current follow-up abort is not swallowed by a pending late stale turn_end", async (t) => {
  const harness = await createRuntimeHarness();
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });

  const {
    messages: [oldMessage, currentMessage],
    replacement,
  } = await setupReplacedGoal(harness, ["old goal", "new goal"]);
  assert.ok(oldMessage && currentMessage);

  await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
  assert.equal(harness.abortCount, 1);

  t.mock.timers.setTime(3_000);
  await emitQueuedTurnThroughContext(harness, [currentMessage], 1);
  t.mock.timers.setTime(5_000);
  await emitTurnEnd(harness, 1, assistantMessage("aborted", { input: 30, output: 12 }));

  let goal = harness.snapshot().goal;
  assert.equal(goal?.goalId, replacement.goalId);
  assert.equal(goal.status, "paused");
  assert.equal(goal.usage.tokensUsed, 42);
  assert.equal(goal.usage.activeSeconds, 2);
  assert.equal(harness.sentMessages.length, 0);

  t.mock.timers.setTime(6_000);
  await emitTurnEnd(harness, 0, assistantMessage("aborted", { input: 20, output: 5 }));

  goal = harness.snapshot().goal;
  assert.equal(goal?.goalId, replacement.goalId);
  assert.equal(goal.status, "paused");
  assert.equal(goal.usage.tokensUsed, 42);
  assert.equal(goal.usage.activeSeconds, 2);
});

nodeTest(
  "cumulative agent_end after back-to-back stale turns in one loop keeps continuation blocked until agent_end, then unblocks replacement goal",
  async (t) => {
    const harness = await createRuntimeHarness();
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });

    const {
      messages: [messageA, messageB],
      replacement,
    } = await setupReplacedGoal(harness, ["goal A", "goal B", "goal C"]);
    assert.ok(messageA && messageB);

    // Turn 0: stale delivery A aborts at context, but provider finishes with stop so the loop drains follow-up B.
    await emitQueuedTurnThroughContext(harness, [messageA], 0);
    assert.equal(harness.abortCount, 1);
    t.mock.timers.tick(2_000);
    const stopTurn0 = assistantMessage("stop", { input: 20, output: 5 });
    await emitTurnEnd(harness, 0, stopTurn0);
    t.mock.timers.tick(100);
    assert.equal(harness.sentMessages.length, 0);

    // Turn 1: stale delivery B aborts at context and ends with aborted, still blocking continuation until agent_end.
    await emitQueuedTurnThroughContext(harness, [messageB], 1);
    assert.equal(harness.abortCount, 2);
    t.mock.timers.tick(1_000);
    const abortedTurn1 = assistantMessage("aborted", { input: 12, output: 3 });
    await emitTurnEnd(harness, 1, abortedTurn1);
    t.mock.timers.tick(100);
    assert.equal(harness.sentMessages.length, 0);

    // Single cumulative agent_end retires both stale obligations without pausing/charging and schedules continuation.
    await emitAgentEnd(harness, [messageA, stopTurn0, messageB, abortedTurn1]);
    assert.equal(harness.sentMessages.length, 0);

    t.mock.timers.tick(0);
    const goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "active");
    assert.equal(goal.usage.tokensUsed, 0);
    assert.equal(goal.usage.activeSeconds, 0);
    assertContinuationQueued(harness, replacement.goalId);
  },
);

nodeTest(
  "stale abort ending in id-less failure agent_end after turn_end does not trigger error recovery and unblocks replacement continuation",
  async (t) => {
    const harness = await createRuntimeHarness();
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });

    const {
      messages: [oldMessage],
      replacement,
    } = await setupReplacedGoal(harness, ["old goal", "new goal"]);
    assert.ok(oldMessage);

    await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
    assert.equal(harness.abortCount, 1);

    t.mock.timers.tick(2_000);
    const failure = assistantMessage("error", { input: 12, output: 3 }, "stream aborted");
    await emitTurnEnd(harness, 0, failure);
    t.mock.timers.tick(100);
    assert.equal(harness.sentMessages.length, 0);

    // Matches Pi agent.js catch path, which emits id-less agent_end([failureMessage]).
    await emitAgentEnd(harness, [failure]);
    assert.equal(harness.sentMessages.length, 0);

    t.mock.timers.tick(0);
    const goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "active");
    assert.equal(goal.usage.tokensUsed, 0);
    assert.equal(goal.usage.activeSeconds, 0);
    assertContinuationQueued(harness, replacement.goalId);
  },
);
