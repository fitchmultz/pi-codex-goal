import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { isRecord } from "../src/validation.ts";
import { userContentFromUnknown } from "./support/context-messages.ts";
import {
  assertContinuationQueued,
  assistantMessage,
  createRuntimeHarness,
  emitProviderContext,
  emitQueuedTurnThroughContext,
  goalCustomContextMessage,
  goalUserContextMessage,
  queuedCustomMessage,
  sessionBeforeCompactEvent,
  sessionCompactEvent,
  sessionShutdownEvent,
  userBeforeAgentStartEvent,
} from "./support/runtime-harness.ts";
import {
  emitAgentEnd,
  emitTurnEnd,
  queueGoalCommand,
  setupReplacedGoal,
} from "./support/stale-queued-work.ts";

nodeTest(
  "stale queued continuation cancels at delivery and aborts at context, not before_agent_start text",
  async () => {
    const harness = await createRuntimeHarness();
    const { message: queuedMessage } = await queueGoalCommand(harness, "ship it");

    await harness.runTool("update_goal", { status: "complete" });
    const beforeStartResults = await harness.emit(
      "before_agent_start",
      userBeforeAgentStartEvent(
        String(userContentFromUnknown(queuedMessage.content)[0]?.text),
        "base prompt",
      ),
    );

    assert.equal(beforeStartResults[0], undefined);
    assert.equal(harness.abortCount, 0);

    const contextResults = await emitQueuedTurnThroughContext(harness, [queuedMessage]);
    assert.equal(contextResults[0], undefined);
    assert.partialDeepStrictEqual(queuedMessage.details, {
      kind: "stale_continuation",
      lifecycle: "cancelled",
    });
    assert.equal(harness.snapshot().goal?.status, "complete");
    assert.equal(harness.abortCount, 1);
  },
);

nodeTest(
  "delivered goal history stays verbatim across later context calls while late duplicates cancel",
  async () => {
    const harness = await createRuntimeHarness();
    const { goal, message: answered, sent } = await queueGoalCommand(harness, "ship it");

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

    const late = queuedCustomMessage(sent, 2);
    assert.deepEqual(await emitQueuedTurnThroughContext(harness, [late], 1), [undefined]);
    assert.equal(late.display, false);
    assert.equal(typeof late.content, "string");
    assert.match(String(late.content), /queued Goal follow-up was cancelled/);
    assert.partialDeepStrictEqual(late.details, {
      kind: "stale_continuation",
      goalId: goal.goalId,
      lifecycle: "cancelled",
    });
  },
);

nodeTest(
  "delivery cancellation covers metadata-owned custom controls, not unrelated custom or user messages",
  async () => {
    const harness = await createRuntimeHarness();
    const { goal, sent } = await queueGoalCommand(harness, "ship it");
    const prompt = sent.message.content;
    if (typeof prompt !== "string") {
      assert.fail("Expected queued goal message content to be a string.");
    }

    const queuedUser = goalUserContextMessage(prompt, 1);
    await harness.runTool("update_goal", { status: "complete" });
    const sentDetails = sent.message.details;
    assert.ok(isRecord(sentDetails));

    const ownedKinds = ["continuation", "command_start", "command_resume"] as const;
    const staleMessages = [
      ...ownedKinds.map((kind) =>
        goalCustomContextMessage({
          content: "queued by details",
          details: { ...sentDetails, kind },
          timestamp: 1,
        }),
      ),
      goalCustomContextMessage({
        content: prompt,
        details: { kind: "other", goalId: goal.goalId },
        timestamp: 1,
      }),
      queuedUser,
    ];

    const results = await emitQueuedTurnThroughContext(harness, staleMessages);
    assert.equal(results[0], undefined);

    for (const [index, message] of staleMessages.entries()) {
      if (index < ownedKinds.length) {
        assert.equal(typeof message.content, "string");
        assert.match(String(message.content), /do not perform its work/);
        assert.partialDeepStrictEqual(message.details, {
          kind: "stale_continuation",
          goalId: goal.goalId,
          lifecycle: "cancelled",
        });
      } else if (message.role === "custom") {
        assert.equal(message.content, prompt);
        assert.partialDeepStrictEqual(message.details, { kind: "other", goalId: goal.goalId });
      } else {
        assert.deepEqual(message, goalUserContextMessage(prompt, 1));
      }
    }
  },
);

nodeTest(
  "mixed stale and current follow-up batch cancels stale work without aborting current goal",
  async () => {
    const harness = await createRuntimeHarness({ idle: false });
    const { goal: oldGoal, message: oldMessage } = await queueGoalCommand(harness, "old goal", 1);
    const { goal: replacement, message: currentMessage } = await queueGoalCommand(
      harness,
      "new goal",
      2,
    );
    harness.clearSentMessages();

    const currentBeforeDelivery = structuredClone(currentMessage);
    const contextResults = await emitQueuedTurnThroughContext(harness, [
      oldMessage,
      currentMessage,
    ]);

    assert.equal(harness.abortCount, 0);
    assert.equal(contextResults[0], undefined);
    assert.match(String(oldMessage.content), /queued Goal follow-up was cancelled/);
    assert.partialDeepStrictEqual(oldMessage.details, {
      kind: "stale_continuation",
      goalId: oldGoal.goalId,
      lifecycle: "cancelled",
    });
    assert.ok(isRecord(currentBeforeDelivery.details));
    assert.deepEqual(currentMessage, {
      ...currentBeforeDelivery,
      details: { ...currentBeforeDelivery.details, lifecycle: "delivered" },
    });

    const completed = assistantMessage("stop", { input: 9, output: 1 });
    await emitTurnEnd(harness, 0, completed);
    await emitAgentEnd(harness, [completed]);

    const goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "active");
    assert.equal(goal.usage.tokensUsed, 10);
    assertContinuationQueued(harness, replacement.goalId);
  },
);

for (const terminalReason of ["aborted", "stop"] as const) {
  nodeTest(
    `stale abort with ${terminalReason} terminal does not pause, charge, or synchronously requeue replacement goal`,
    async (t) => {
      const harness = await createRuntimeHarness();
      t.mock.timers.enable({ apis: ["Date"], now: 1_000 });

      const {
        messages: [oldMessage],
        replacement,
      } = await setupReplacedGoal(harness, ["old goal", "new goal"]);
      assert.ok(oldMessage);

      await emitQueuedTurnThroughContext(harness, [oldMessage]);
      assert.equal(harness.abortCount, 1);

      const terminal = assistantMessage(terminalReason, { input: 20, output: 5 });
      await emitTurnEnd(harness, 0, terminal);
      await emitAgentEnd(harness, [oldMessage, terminal]);

      t.mock.timers.setTime(5_000);
      await harness.emit("session_shutdown", sessionShutdownEvent());

      const goal = harness.snapshot().goal;
      assert.equal(goal?.goalId, replacement.goalId);
      assert.equal(goal.status, "active");
      assert.equal(goal.usage.tokensUsed, 0);
      assert.equal(goal.usage.activeSeconds, 0);
      assert.equal(harness.sentMessages.length, 0);
    },
  );
}

nodeTest(
  "compaction during active stale abort skips persistence, accounting, and continuation until real work resumes",
  async (t) => {
    const harness = await createRuntimeHarness();
    t.mock.timers.enable({ apis: ["Date"], now: 1_000 });

    const { message: oldMessage } = await queueGoalCommand(harness, "old goal", 1);
    await harness.runCommand("clear");
    await harness.runTool("create_goal", { objective: "new goal" });
    const replacement = harness.snapshot().goal;
    assert.ok(replacement);
    assert.equal(replacement.objective, "new goal");
    const entryCountBeforeCompaction = harness.entries.length;
    harness.clearSentMessages();

    await emitQueuedTurnThroughContext(harness, [oldMessage], 0);
    assert.equal(harness.abortCount, 1);

    t.mock.timers.setTime(5_000);
    await harness.emit("session_before_compact", sessionBeforeCompactEvent());
    await harness.emit("session_compact", sessionCompactEvent());

    assert.equal(harness.entries.length, entryCountBeforeCompaction);
    assert.equal(harness.sentMessages.length, 0);
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
    assert.equal(harness.snapshot().goal?.usage.activeSeconds, 0);

    await emitTurnEnd(harness, 0, assistantMessage("aborted", { input: 20, output: 5 }));
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);

    t.mock.timers.setTime(6_000);
    await emitQueuedTurnThroughContext(harness, [goalUserContextMessage("continue now", 2)], 1);
    t.mock.timers.setTime(8_000);
    await emitTurnEnd(harness, 1, assistantMessage("stop", { input: 7, output: 3 }));

    const goal = harness.snapshot().goal;
    assert.equal(goal?.goalId, replacement.goalId);
    assert.equal(goal.status, "active");
    assert.equal(goal.usage.tokensUsed, 10);
    assert.equal(goal.usage.activeSeconds, 2);
    assertContinuationQueued(harness, replacement.goalId);
  },
);
