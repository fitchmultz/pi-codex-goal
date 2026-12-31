import assert from "node:assert/strict";
import type { AssistantMessage } from "@earendil-works/pi-ai";

import type { ThreadGoal } from "../../src/types.ts";
import type { QueuedGoalContextCarrier } from "./context-messages.ts";
import { queuedCustomMessage, type RuntimeHarness, type SentMessage } from "./runtime-harness.ts";

export interface QueuedGoalCommand {
  goal: ThreadGoal;
  message: QueuedGoalContextCarrier;
  sent: SentMessage;
}

export async function queueGoalCommand(
  harness: RuntimeHarness,
  objective: string,
  timestamp = 1,
): Promise<QueuedGoalCommand> {
  await harness.runCommand(objective);
  const sent = harness.sentMessages.at(-1);
  assert.ok(sent, `Expected /goal ${objective} to queue a delivery.`);
  const goal = harness.snapshot().goal;
  assert.ok(goal, `Expected /goal ${objective} to persist an active goal.`);
  assert.equal(goal.objective, objective);
  return { goal, message: queuedCustomMessage(sent, timestamp), sent };
}

export async function setupReplacedGoal(
  harness: RuntimeHarness,
  objectives: readonly [string, string, ...string[]],
): Promise<{
  messages: QueuedGoalContextCarrier[];
  replacement: ThreadGoal;
}> {
  const messages: QueuedGoalContextCarrier[] = [];
  let replacement: ThreadGoal | undefined;

  for (const [index, objective] of objectives.entries()) {
    const queued = await queueGoalCommand(harness, objective, index + 1);
    messages.push(queued.message);
    replacement = queued.goal;
  }

  assert.ok(replacement);
  harness.clearSentMessages();
  return { messages, replacement };
}

export async function emitTurnEnd(
  harness: RuntimeHarness,
  turnIndex: number,
  message: AssistantMessage,
): Promise<void> {
  await harness.emit("turn_end", {
    type: "turn_end",
    turnIndex,
    message,
    toolResults: [],
  });
}

export async function emitAgentEnd(
  harness: RuntimeHarness,
  messages: readonly object[],
): Promise<void> {
  await harness.emit("agent_end", {
    type: "agent_end",
    messages: [...messages],
  });
}

export function assertContinuationQueued(harness: RuntimeHarness, goalId: string): void {
  assert.equal(harness.sentMessages.length, 1);
  assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
    kind: "continuation",
    goalId,
  });
}
