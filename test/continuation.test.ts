import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { CONTINUATION_RETRY_MS } from "../src/runtime-config.ts";
import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import {
  assistantMessage,
  createRuntimeHarness,
  deliverQueuedMessage,
  goalUserContextMessage,
  type RuntimeHarness,
  userBeforeAgentStartEvent,
} from "./support/runtime-harness.ts";

async function startCommandTurn(
  options?: Parameters<typeof createRuntimeHarness>[0],
): Promise<RuntimeHarness> {
  const harness = await createRuntimeHarness(options);
  await harness.runCommand("ship it");
  const queued = harness.sentMessages[0];
  assert.ok(queued);
  harness.clearSentMessages();
  await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
  await deliverQueuedMessage(harness, queued);
  return harness;
}

nodeTest("completed turns count input plus output and continue active goals", async () => {
  const harness = await startCommandTurn();

  await harness.emit("turn_end", {
    type: "turn_end",
    turnIndex: 0,
    message: assistantMessage("stop", {
      input: 30,
      output: 12,
      cacheRead: 500,
      cacheWrite: 600,
      totalTokens: 1_142,
    }),
    toolResults: [],
  });

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "active");
  assert.equal(goal.usage.tokensUsed, 42);
  assert.equal(harness.sentMessages.length, 1);
  assert.equal(harness.sentMessages[0]?.message.customType, CUSTOM_ENTRY_TYPE);
  assert.partialDeepStrictEqual(harness.sentMessages[0].message.details, {
    kind: "continuation",
    goalId: goal.goalId,
  });
});

nodeTest(
  "tool-use turn ends do not queue continuation before tool execution finishes",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    harness.clearSentMessages();

    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: assistantMessage("toolUse", { input: 10, output: 3 }),
      toolResults: [],
    });

    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.sentMessages.length, 0);
  },
);

nodeTest("agent_end queues continuation while the host is still running", async () => {
  const harness = await createRuntimeHarness({ idle: false });
  await harness.runCommand("ship it");
  const queued = harness.sentMessages[0];
  assert.ok(queued);
  await deliverQueuedMessage(harness, queued);
  harness.clearSentMessages();

  await harness.emit("agent_settled", { type: "agent_settled" });
  assert.equal(harness.sentMessages.length, 0);

  await harness.emit("agent_end", {
    type: "agent_end",
    messages: [assistantMessage("stop", { input: 30, output: 12 })],
  });
  assert.equal(harness.sentMessages.length, 1);
});

nodeTest("agent end waits for idle before continuing active goals", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = await startCommandTurn({ idle: false, pendingMessages: true });

  await harness.emit("agent_end", {
    type: "agent_end",
    messages: [assistantMessage("stop", { input: 30, output: 12 })],
  });

  assert.equal(harness.sentMessages.length, 0);
  harness.setIdle(true);
  harness.setPendingMessages(false);
  t.mock.timers.tick(CONTINUATION_RETRY_MS);

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "active");
  assert.equal(harness.sentMessages.length, 1);
  assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
    kind: "continuation",
    goalId: goal.goalId,
  });
});

nodeTest("completing a goal cancels a scheduled continuation before it is sent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = await createRuntimeHarness({ idle: false, pendingMessages: true });
  await harness.runCommand("ship it");
  harness.clearSentMessages();

  await harness.emit("agent_end", {
    type: "agent_end",
    messages: [assistantMessage("stop", { input: 30, output: 12 })],
  });
  assert.equal(harness.sentMessages.length, 0);

  await harness.runTool("update_goal", { status: "complete" });
  harness.setIdle(true);
  harness.setPendingMessages(false);
  t.mock.timers.tick(CONTINUATION_RETRY_MS);

  assert.equal(harness.snapshot().goal?.status, "complete");
  assert.equal(harness.sentMessages.length, 0);
});

nodeTest("goal follow-up guard resets when custom-message continuations start", async () => {
  const harness = await createRuntimeHarness();
  await harness.runTool("create_goal", { objective: "ship it" });
  harness.clearSentMessages();

  await harness.emit("agent_end", {
    type: "agent_end",
    messages: [assistantMessage("stop", { input: 30, output: 12 })],
  });
  assert.equal(harness.sentMessages.length, 1);
  const queued = harness.sentMessages[0];
  assert.ok(queued);
  harness.clearSentMessages();

  await harness.emit("turn_start", { type: "turn_start", turnIndex: 1, timestamp: 2 });
  await deliverQueuedMessage(harness, queued);
  assert.equal(harness.abortCount, 0);
  await harness.emit("agent_end", {
    type: "agent_end",
    messages: [assistantMessage("stop", { input: 5, output: 6 })],
  });

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "active");
  assert.equal(harness.sentMessages.length, 1);
  assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
    kind: "continuation",
    goalId: goal.goalId,
  });
});

nodeTest("auto-queued continuations use the compact prompt", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  const commandStart = harness.sentMessages[0];
  assert.ok(commandStart);
  const startPrompt = commandStart.message.content;
  assert.ok(typeof startPrompt === "string");
  assert.match(startPrompt, /<untrusted_objective>/);

  harness.clearSentMessages();
  await harness.emit("before_agent_start", userBeforeAgentStartEvent(startPrompt));
  await harness.emit("agent_end", {
    type: "agent_end",
    messages: [assistantMessage("stop", { input: 1, output: 1 })],
  });

  const continuation = harness.sentMessages[0];
  assert.ok(continuation);
  const content = continuation.message.content;
  assert.ok(typeof content === "string");
  assert.doesNotMatch(content, /<untrusted_objective>/);
  assert.match(content, /get_goal/);
});

nodeTest("assistant error turns do not immediately queue continuation", async () => {
  const harness = await startCommandTurn();

  await harness.emit("turn_end", {
    type: "turn_end",
    turnIndex: 0,
    message: assistantMessage("error", { input: 30, output: 12 }, "websocket closed"),
    toolResults: [],
  });

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "active");
  assert.equal(goal.usage.tokensUsed, 42);
  assert.equal(harness.sentMessages.length, 0);
});

async function finishQueuedCustomRun(
  harness: RuntimeHarness,
  queued: NonNullable<(typeof harness.sentMessages)[number]>,
  toolNames: readonly string[],
): Promise<void> {
  await harness.emit("agent_start", { type: "agent_start" });
  harness.setIdle(false);
  const runMessages: object[] = [];
  let turnIndex = 0;

  // Pi emits turn_start before the initial custom message_start for triggerTurn custom prompts.
  await harness.emit("turn_start", { type: "turn_start", turnIndex, timestamp: turnIndex + 1 });
  await deliverQueuedMessage(harness, queued);

  if (toolNames.length > 0) {
    const toolUseMessage = {
      ...assistantMessage("toolUse", { input: 8, output: 2 }),
      content: toolNames.map((name, index) => ({
        type: "toolCall" as const,
        id: `tool-call-${index}`,
        name,
        arguments: {},
      })),
    };
    for (const [index, toolName] of toolNames.entries()) {
      await harness.emit("tool_execution_end", {
        type: "tool_execution_end",
        toolCallId: `tool-call-${index}`,
        toolName,
        args: {},
        result: {},
        isError: false,
      });
    }
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex,
      message: toolUseMessage,
      toolResults: [],
    });
    runMessages.push(toolUseMessage);
    turnIndex += 1;
    await harness.emit("turn_start", { type: "turn_start", turnIndex, timestamp: turnIndex + 1 });
  }

  const stopMessage = assistantMessage("stop", { input: 10, output: 3 });
  runMessages.push(stopMessage);
  await harness.emit("turn_end", {
    type: "turn_end",
    turnIndex,
    message: stopMessage,
    toolResults: [],
  });
  await harness.emit("agent_end", { type: "agent_end", messages: runMessages });
}

async function queueHiddenContinuation(
  harness: RuntimeHarness,
): Promise<NonNullable<(typeof harness.sentMessages)[number]>> {
  await harness.runCommand("ship it");
  const commandStart = harness.sentMessages[0];
  assert.ok(commandStart);
  harness.clearSentMessages();

  // command_start is not a hidden continuation; finishing it should queue one.
  await finishQueuedCustomRun(harness, commandStart, ["bash"]);
  const continuation = harness.sentMessages[0];
  assert.ok(continuation);
  assert.partialDeepStrictEqual(continuation.message.details, {
    kind: "continuation",
    goalId: harness.snapshot().goal?.goalId,
  });
  harness.clearSentMessages();
  return continuation;
}

for (const toolName of ["get_goal", "pi__get_goal"] as const) {
  nodeTest(
    `hidden custom continuation that only calls ${toolName} pauses without queuing another continuation`,
    async () => {
      const harness = await createRuntimeHarness();
      const continuation = await queueHiddenContinuation(harness);
      harness.footerStatuses.length = 0;

      await finishQueuedCustomRun(harness, continuation, [toolName]);

      const goal = harness.snapshot().goal;
      assert.equal(goal?.status, "paused");
      assert.equal(harness.sentMessages.length, 0);
      assert.match(harness.footerStatuses.at(-1) ?? "", /Goal needs attention/);
      assert.match(harness.footerStatuses.at(-1) ?? "", /re-inspected goal status/);
    },
  );
}

nodeTest("hidden custom continuation with actionable tools still queues continuation", async () => {
  const harness = await createRuntimeHarness();
  const continuation = await queueHiddenContinuation(harness);

  await finishQueuedCustomRun(harness, continuation, ["get_goal", "bash"]);

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "active");
  assert.equal(harness.sentMessages.length, 1);
  assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
    kind: "continuation",
    goalId: goal.goalId,
  });
});

nodeTest("user-driven get_goal-only run stays active and can continue", async () => {
  const harness = await createRuntimeHarness({ idle: false });
  await harness.runCommand("ship it");
  harness.clearSentMessages();

  await harness.emit("agent_start", { type: "agent_start" });
  await harness.emit("message_start", {
    type: "message_start",
    message: goalUserContextMessage("what is blocking the goal?"),
  });
  await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
  await harness.emit("turn_end", {
    type: "turn_end",
    turnIndex: 0,
    message: assistantMessage("toolUse", { input: 8, output: 2 }),
    toolResults: [],
  });
  await harness.emit("tool_execution_end", {
    type: "tool_execution_end",
    toolCallId: "tool-call",
    toolName: "get_goal",
    args: {},
    result: {},
    isError: false,
  });
  const stopMessage = assistantMessage("stop", { input: 10, output: 3 });
  await harness.emit("turn_start", { type: "turn_start", turnIndex: 1, timestamp: 2 });
  await harness.emit("turn_end", {
    type: "turn_end",
    turnIndex: 1,
    message: stopMessage,
    toolResults: [],
  });
  await harness.emit("agent_end", { type: "agent_end", messages: [stopMessage] });

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "active");
  assert.equal(harness.sentMessages.length, 1);
  assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
    kind: "continuation",
    goalId: goal.goalId,
  });
});
