import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import {
  assistantMessage,
  createRuntimeHarness,
  deliverQueuedMessage,
  type RuntimeHarness,
  sessionCompactEvent,
  sessionShutdownEvent,
  userBeforeAgentStartEvent,
} from "./support/runtime-harness.ts";

async function startDeliveredGoal(
  options?: Parameters<typeof createRuntimeHarness>[0],
): Promise<RuntimeHarness> {
  const harness = await createRuntimeHarness(options);
  await harness.runCommand("ship it");
  const queued = harness.sentMessages[0];
  assert.ok(queued);
  harness.clearSentMessages();
  await deliverQueuedMessage(harness, queued);
  return harness;
}

nodeTest(
  "session compaction queues continuation for active goals after the compaction event unwinds",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const harness = await startDeliveredGoal();

    await harness.emit("session_compact", sessionCompactEvent());

    const goal = harness.snapshot().goal;
    assert.equal(goal?.status, "active");
    assert.equal(harness.sentMessages.length, 0);

    t.mock.timers.tick(1);
    assert.equal(harness.sentMessages.length, 1);
    assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
      kind: "continuation",
      goalId: goal.goalId,
    });
  },
);

nodeTest("session compaction accelerates an existing idle retry after length stops", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = await createRuntimeHarness({ idle: false, pendingMessages: true });
  await harness.runCommand("ship it");
  const queued = harness.sentMessages[0];
  assert.ok(queued);
  harness.clearSentMessages();

  await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
  await deliverQueuedMessage(harness, queued);
  await harness.emit("turn_end", {
    type: "turn_end",
    turnIndex: 0,
    message: assistantMessage("length", { input: 30, output: 12 }),
    toolResults: [],
  });
  assert.equal(harness.sentMessages.length, 0);

  harness.setIdle(true);
  harness.setPendingMessages(false);
  await harness.emit("session_compact", sessionCompactEvent());

  t.mock.timers.tick(1);
  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "active");
  assert.equal(harness.sentMessages.length, 1);
  assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
    kind: "continuation",
    goalId: goal.goalId,
  });
});

nodeTest(
  "session compaction continuation is cancelled if a host retry starts before the deferred check",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const harness = await startDeliveredGoal();

    await harness.emit("session_compact", sessionCompactEvent());
    assert.equal(harness.sentMessages.length, 0);

    await harness.emit(
      "before_agent_start",
      userBeforeAgentStartEvent("host compact-and-retry prompt"),
    );
    await harness.emit("agent_start", { type: "agent_start" });
    harness.setIdle(false);
    t.mock.timers.tick(1);
    assert.equal(harness.sentMessages.length, 0);

    await harness.emit("agent_end", {
      type: "agent_end",
      messages: [assistantMessage("stop", { input: 1, output: 1 })],
    });
    const goal = harness.snapshot().goal;
    assert.equal(goal?.status, "active");
    assert.equal(harness.sentMessages.length, 1);
    assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
      kind: "continuation",
      goalId: goal.goalId,
    });
  },
);

nodeTest(
  "repeated session_compact events before the deferred check queue at most one continuation",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const harness = await startDeliveredGoal();

    for (let index = 0; index < 3; index += 1) {
      await harness.emit(
        "session_compact",
        sessionCompactEvent({
          summary: `compact summary ${index}`,
          tokensBefore: 100 + index,
        }),
      );
    }

    t.mock.timers.tick(1);
    const goal = harness.snapshot().goal;
    assert.equal(goal?.status, "active");
    assert.equal(harness.sentMessages.length, 1);
    assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
      kind: "continuation",
      goalId: goal.goalId,
    });
  },
);

nodeTest("session shutdown cancels deferred session_compact continuations", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = await startDeliveredGoal();

  await harness.emit("session_compact", sessionCompactEvent());
  await harness.emit("session_shutdown", sessionShutdownEvent());

  t.mock.timers.tick(1);
  assert.equal(harness.sentMessages.length, 0);
});
