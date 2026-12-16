import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { compactContinuationPrompt, continuationPrompt } from "../src/prompts.ts";
import {
  type QueuedGoalContextCarrier,
  userContentFromUnknown,
} from "./support/context-messages.ts";
import {
  assistantMessage,
  createRuntimeHarness,
  emitProviderContext,
  emitQueuedTurnThroughContext,
  goalCustomContextMessage,
  goalUserContextMessage,
  queuedCustomMessage,
  userBeforeAgentStartEvent,
} from "./support/runtime-harness.ts";

nodeTest("provider context leaves every active-goal continuation verbatim", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  const goal = harness.snapshot().goal;
  assert.ok(goal);

  const messages = [
    goalCustomContextMessage({
      content: continuationPrompt(goal),
      details: { kind: "command_start", goalId: goal.goalId },
      timestamp: 1,
    }),
    goalCustomContextMessage({
      content: compactContinuationPrompt({
        ...goal,
        usage: { ...goal.usage, tokensUsed: 1, activeSeconds: 1 },
      }),
      details: { kind: "continuation", goalId: goal.goalId },
      timestamp: 2,
    }),
    goalCustomContextMessage({
      content: compactContinuationPrompt({
        ...goal,
        usage: { ...goal.usage, tokensUsed: 99, activeSeconds: 42 },
      }),
      details: { kind: "continuation", goalId: goal.goalId },
      timestamp: 3,
    }),
  ];

  const results = await emitProviderContext(harness, messages);
  assert.deepEqual(results, [undefined]);
});

nodeTest(
  "answered goal work stays verbatim as its goal pauses, resumes, completes and is replaced",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    const goal = harness.snapshot().goal;
    assert.ok(goal);

    const pastedMarker = goalUserContextMessage(continuationPrompt(goal), 5);
    const transcript: QueuedGoalContextCarrier[] = [
      goalCustomContextMessage({
        content: continuationPrompt(goal),
        details: { kind: "command_start", goalId: goal.goalId },
        timestamp: 1,
      }),
      assistantMessage("stop", { input: 1, output: 1 }),
      goalCustomContextMessage({
        content: compactContinuationPrompt(goal),
        details: { kind: "continuation", goalId: goal.goalId },
        timestamp: 3,
      }),
      assistantMessage("stop", { input: 1, output: 1 }),
      pastedMarker,
      assistantMessage("stop", { input: 1, output: 1 }),
    ];

    // Prompt caches match the request prefix exactly, so no goal transition may change sent messages.
    for (const transition of ["pause", "resume", "complete", "replace"] as const) {
      if (transition === "complete") {
        await harness.runTool("update_goal", { status: "complete" });
      } else if (transition === "replace") {
        await harness.runCommand("ship something else");
      } else {
        await harness.runCommand(transition);
      }
      assert.deepEqual(
        await emitProviderContext(harness, transcript),
        [undefined],
        `after ${transition}`,
      );
    }
    assert.equal(harness.snapshot().goal?.objective, "ship something else");
  },
);

nodeTest(
  "pasted continuation marker input across interactive, rpc, and extension sources is never swallowed",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    const goal = harness.snapshot().goal;
    assert.ok(goal);
    const markerPrompt = `<pi_goal_continuation goal_id="${goal.goalId}">${continuationPrompt(goal)}</pi_goal_continuation>`;

    for (const [index, source] of (["interactive", "rpc", "extension"] as const).entries()) {
      const inputResults = await harness.emit("input", {
        type: "input",
        text: markerPrompt,
        source,
      });
      assert.equal(inputResults[0], undefined);
      const beforeAgentResults = await harness.emit(
        "before_agent_start",
        userBeforeAgentStartEvent(markerPrompt, "base prompt"),
      );
      assert.equal(beforeAgentResults[0], undefined);

      const userMessage = goalUserContextMessage(markerPrompt, index + 1);
      const mixed = [
        goalCustomContextMessage({
          content: compactContinuationPrompt(goal),
          details: { kind: "continuation", goalId: goal.goalId },
          timestamp: 10 + index,
        }),
        userMessage,
      ];
      const contextResults = await emitQueuedTurnThroughContext(harness, mixed, index);
      assert.equal(contextResults[0], undefined);
      assert.equal(userContentFromUnknown(userMessage.content)[0]?.text, markerPrompt);
      assert.equal(harness.abortCount, 0);
    }

    await harness.runTool("update_goal", { status: "complete" });
    const afterCompleteUser = goalUserContextMessage(markerPrompt, 99);
    assert.deepEqual(await emitQueuedTurnThroughContext(harness, [afterCompleteUser], 3), [
      undefined,
    ]);
    assert.equal(userContentFromUnknown(afterCompleteUser.content)[0]?.text, markerPrompt);
    assert.equal(harness.snapshot().goal?.status, "complete");
    assert.equal(harness.abortCount, 0);
  },
);

nodeTest("latest active continuation remains runnable", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  const goal = harness.snapshot().goal;
  assert.ok(goal);

  const queued = harness.sentMessages[0];
  assert.ok(queued);
  const latest = queuedCustomMessage(queued, 2);
  const contextResults = await emitQueuedTurnThroughContext(harness, [latest], 0);
  assert.equal(contextResults[0], undefined);
  const latestContent = String(latest.content);
  assert.match(latestContent, /<untrusted_objective>/);

  harness.clearSentMessages();
  await harness.emit("before_agent_start", userBeforeAgentStartEvent(latestContent));
  await harness.emit("agent_end", {
    type: "agent_end",
    messages: [assistantMessage("stop", { input: 1, output: 1 })],
  });

  assert.equal(harness.snapshot().goal?.status, "active");
  assert.equal(harness.sentMessages.length, 1);
  assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
    kind: "continuation",
    goalId: goal.goalId,
  });
});

nodeTest("a cancellation recorded while the goal was paused is kept after it resumes", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  const goal = harness.snapshot().goal;
  assert.ok(goal);

  await harness.runCommand("pause");
  const queued = harness.sentMessages[0];
  assert.ok(queued);
  const delivered = queuedCustomMessage(queued);
  await emitQueuedTurnThroughContext(harness, [delivered], 0);
  assert.equal(harness.abortCount, 1);
  assert.match(String(delivered.content), /cancelled before running/);
  const cancelled = structuredClone(delivered);

  await harness.runCommand("resume");
  assert.equal(harness.snapshot().goal?.status, "active");
  assert.deepEqual(
    await emitProviderContext(harness, [
      delivered,
      assistantMessage("aborted", { input: 1, output: 1 }),
    ]),
    [undefined],
  );
  assert.deepEqual(delivered, cancelled);
});
