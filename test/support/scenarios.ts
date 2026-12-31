import assert from "node:assert/strict";

import {
  createThreadGoal,
  reconstructHostOverflowCapNeedsUserReset,
  setEntry,
} from "../../src/state.ts";
import { CUSTOM_ENTRY_TYPE } from "../../src/types.ts";
import {
  createRuntimeHarness,
  emitHostSessionCompact,
  emitPersistentAssistantError,
  emitQueuedTurnThroughContext,
  queuedCustomMessage,
  type RuntimeHarness,
} from "./runtime-harness.ts";

const recoveryErrors = {
  overflow: "context_length_exceeded",
  transient: "websocket closed",
};
type RecoveryKind = keyof typeof recoveryErrors;

export function replaceHarnessBranchWithGoal(
  harness: RuntimeHarness,
  objective: string,
): ReturnType<typeof createThreadGoal> {
  const branchGoal = createThreadGoal(objective);
  harness.replaceBranch([
    {
      type: "custom",
      id: `entry-branch-${objective.replace(/\s+/g, "-")}`,
      parentId: null,
      timestamp: new Date(0).toISOString(),
      customType: CUSTOM_ENTRY_TYPE,
      data: setEntry(branchGoal, "command"),
    },
  ]);
  return branchGoal;
}

export async function givenOverflowPausedGoal(objective = "ship it"): Promise<{
  harness: RuntimeHarness;
  goal: NonNullable<ReturnType<RuntimeHarness["snapshot"]>["goal"]>;
}> {
  const harness = await createRuntimeHarness();
  await harness.runCommand(objective);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) {
      await harness.emit("agent_start", { type: "agent_start" });
    }
    await emitPersistentAssistantError(harness, attempt, recoveryErrors.overflow);
    await emitHostSessionCompact(harness, { willRetry: true });
  }

  const goal = harness.snapshot().goal;
  assert.ok(goal);
  assert.equal(goal.status, "paused");
  assert.equal(reconstructHostOverflowCapNeedsUserReset(harness.entries), true);
  return { harness, goal };
}

async function startPendingRecovery(harness: RuntimeHarness, kind: RecoveryKind): Promise<void> {
  harness.clearSentMessages();
  harness.footerStatuses.length = 0;
  await emitPersistentAssistantError(harness, 0, recoveryErrors[kind]);
  assert.equal(harness.snapshot().goal?.status, "active");
}

async function givenPendingRecovery(
  objective: string,
  kind: RecoveryKind,
): Promise<RuntimeHarness> {
  const harness = await createRuntimeHarness();
  await harness.runCommand(objective);
  await startPendingRecovery(harness, kind);
  return harness;
}

export function givenPendingTransientRecovery(objective = "ship it"): Promise<RuntimeHarness> {
  return givenPendingRecovery(objective, "transient");
}

export function givenPendingOverflowRecovery(objective = "ship it"): Promise<RuntimeHarness> {
  return givenPendingRecovery(objective, "overflow");
}

export async function emitPendingRecoveryShutdown(
  harness: RuntimeHarness,
  kind: RecoveryKind,
): Promise<ReturnType<RuntimeHarness["snapshot"]>["goal"]> {
  await harness.shutdown("quit");
  const pausedGoal = harness.snapshot().goal;
  assert.equal(pausedGoal?.status, "paused");
  const footer = harness.footerStatuses.at(-1) ?? "";
  assert.match(footer, /\/goal resume/);
  assert.match(
    footer,
    kind === "overflow" ? /context overflow/ : /provider error \(websocket closed\)/,
  );
  return pausedGoal;
}

export async function givenPendingRecoveryWithStaleQueuedAbort(
  kind: RecoveryKind,
): Promise<{ harness: RuntimeHarness }> {
  const harness = await createRuntimeHarness();

  await harness.runCommand("old goal");
  const oldQueued = harness.sentMessages[0];
  assert.ok(oldQueued);
  const oldMessage = queuedCustomMessage(oldQueued);

  await harness.runCommand("ship it");
  const activeGoal = harness.snapshot().goal;
  assert.ok(activeGoal);

  await startPendingRecovery(harness, kind);
  assert.doesNotMatch(harness.footerStatuses.at(-1) ?? "", /\/goal resume/);

  await emitQueuedTurnThroughContext(harness, [oldMessage]);
  assert.equal(harness.abortCount, 1);

  const pausedGoal = await emitPendingRecoveryShutdown(harness, kind);
  assert.ok(pausedGoal);
  assert.equal(pausedGoal.goalId, activeGoal.goalId);

  return { harness };
}
