import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { compactContinuationPrompt } from "../src/prompts.ts";
import {
  assistantMessage,
  createRuntimeHarness,
  emitProviderContext,
  emitQueuedTurnThroughContext,
  goalUserContextMessage,
  queuedCustomMessage,
  userBeforeAgentStartEvent,
} from "./support/runtime-harness.ts";

nodeTest(
  "the latest goal follow-up runs and remains verbatim in provider history after replacement",
  async () => {
    const h = await createRuntimeHarness();
    await h.runCommand("ship it");
    const start = h.sentMessages[0];
    assert.ok(start);
    const deliveredStart = queuedCustomMessage(start);
    await emitQueuedTurnThroughContext(h, [deliveredStart]);
    const answer = assistantMessage("stop", { input: 1, output: 1 });
    await h.emit("agent_end", { type: "agent_end", messages: [deliveredStart, answer] });
    const followUp = h.sentMessages[1];
    assert.ok(followUp);
    const continuation = queuedCustomMessage(followUp, 3);
    const messages = [deliveredStart, answer, continuation];
    assert.deepEqual(await emitQueuedTurnThroughContext(h, [continuation], 1), [undefined]);
    assert.partialDeepStrictEqual(continuation.details, {
      kind: "continuation",
      lifecycle: "delivered",
    });
    assert.equal(h.abortCount, 0);
    messages.push(assistantMessage("stop", { input: 2, output: 1 }));
    const sentPrefix = structuredClone(messages);

    await h.runTool("update_goal", { status: "complete" });
    await h.runCommand("ship something else");
    assert.equal(h.snapshot().goal?.objective, "ship something else");
    // Provider prompt caches depend on retaining the exact prefix of previous requests.
    assert.deepEqual(await emitProviderContext(h, messages), [undefined]);
    assert.deepEqual(messages, sentPrefix);
  },
);

nodeTest(
  "extension user input with a legacy goal marker reaches provider context as ordinary text",
  async () => {
    const h = await createRuntimeHarness();
    await h.runCommand("ship it");
    const goal = h.snapshot().goal;
    assert.ok(goal);
    const text = `<pi_goal_continuation goal_id="${goal.goalId}">${compactContinuationPrompt(goal)}</pi_goal_continuation>`;
    await h.runTool("update_goal", { status: "complete" });
    assert.deepEqual(await h.emit("input", { type: "input", text, source: "extension" }), [
      undefined,
    ]);
    await h.emit("before_agent_start", userBeforeAgentStartEvent(text));
    const message = goalUserContextMessage(text);
    assert.deepEqual(await emitQueuedTurnThroughContext(h, [message]), [undefined]);
    assert.deepEqual(message.content, [{ type: "text", text }]);
    assert.equal(h.abortCount, 0);
    assert.equal(h.snapshot().goal?.status, "complete");
  },
);

nodeTest(
  "resuming a goal does not rewrite a cancellation already recorded in provider history",
  async () => {
    const h = await createRuntimeHarness();
    await h.runCommand("ship it");
    await h.runCommand("pause");
    const queued = h.sentMessages[0];
    assert.ok(queued);
    const delivered = queuedCustomMessage(queued);
    await emitQueuedTurnThroughContext(h, [delivered]);
    assert.equal(h.abortCount, 1);
    assert.partialDeepStrictEqual(delivered.details, { lifecycle: "cancelled" });
    const messages = [delivered, assistantMessage("aborted", { input: 1, output: 1 })];
    const sentPrefix = structuredClone(messages);

    await h.runCommand("resume");
    assert.equal(h.snapshot().goal?.status, "active");
    assert.deepEqual(await emitProviderContext(h, messages), [undefined]);
    assert.deepEqual(messages, sentPrefix);
  },
);
