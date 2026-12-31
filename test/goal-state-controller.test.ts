import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { createGoalPersistence } from "../src/goal-persistence.ts";
import type { StatusContext } from "../src/goal-runtime-status.ts";
import { createGoalStateController } from "../src/goal-state-controller.ts";
import { createGoalRecoveryMachine } from "../src/recovery-machine.ts";
import { createThreadGoal, reconstructGoalBranch, updateGoalStatus } from "../src/state.ts";
import type { ThreadGoal } from "../src/types.ts";
import { testUi } from "./support/sdk-fixture.ts";

function createController(goal: ThreadGoal | null) {
  const recovery = createGoalRecoveryMachine();
  const journal: { type: string; customType: string; data: unknown }[] = [];
  const queued: { goalId: string; savedGoalId: string | undefined }[] = [];
  let pendingGoalId = goal?.status === "active" ? goal.goalId : null;
  let refreshCount = 0;
  const pi = {
    appendEntry(customType: string, data: unknown) {
      journal.push({ type: "custom", customType, data });
    },
  } satisfies Pick<ExtensionAPI, "appendEntry">;
  const persistence = createGoalPersistence({ pi });
  persistence.setGoalSnapshot(goal);
  const replay = () => reconstructGoalBranch(journal);
  const noop = () => undefined;
  const controller = createGoalStateController({
    pi,
    persistence,
    invalidateDeliveries: noop,
    getRecoveryState: () => recovery,
    transitionEffectHandlers: {
      clearContinuation: () => {
        pendingGoalId = null;
      },
      clearActiveAccounting: noop,
      resetRecovery: noop,
      clearBudgetWarning: noop,
      clearHostOverflowRecovery: noop,
      setRecoveryPausedAttention: noop,
      markContinuationQueued: (goalId) => {
        pendingGoalId = goalId;
        queued.push({ goalId, savedGoalId: replay().snapshot.goal?.goalId });
      },
      stopStatusRefresh: noop,
    },
    refreshUi: () => {
      refreshCount += 1;
    },
  });
  return {
    controller,
    journal,
    recovery,
    replay,
    queued,
    get pendingGoalId() {
      return pendingGoalId;
    },
    get refreshCount() {
      return refreshCount;
    },
  };
}

nodeTest("goal snapshots cannot be changed by their writers or readers", () => {
  const goal = createThreadGoal("ship it", null, 1);
  const { controller } = createController(goal);

  goal.objective = "mutated source";
  goal.usage.tokensUsed = 999;
  const read = controller.getGoal();
  assert.ok(read);
  assert.equal(read.objective, "ship it");
  assert.equal(read.usage.tokensUsed, 0);

  read.objective = "mutated read";
  read.usage.tokensUsed = 123;
  assert.partialDeepStrictEqual(controller.getGoal(), {
    objective: "ship it",
    usage: { tokensUsed: 0 },
  });
});

nodeTest("a command queues the replacement only after saving it and clear cancels it", () => {
  const original = createThreadGoal("original", null, 1);
  const harness = createController(original);
  const replacement = createThreadGoal("replacement", null, 2);
  harness.controller.applyGoalTransition(
    { kind: "set", nextGoal: replacement, source: "command" },
    null,
  );
  assert.deepEqual(harness.queued, [
    { goalId: replacement.goalId, savedGoalId: replacement.goalId },
  ]);
  assert.equal(harness.pendingGoalId, replacement.goalId);

  harness.controller.applyGoalTransition({ kind: "clear", source: "command" }, null);
  assert.equal(harness.pendingGoalId, null);
  assert.deepEqual(harness.replay().snapshot, { goal: null, hasGoal: false });
});

nodeTest(
  "active overflow stops continuation, shows recovery, and durably requires user reset",
  () => {
    const harness = createController(createThreadGoal("ship it", null, 1));
    const ctx = { mode: "print", ui: testUi() } satisfies StatusContext;

    harness.controller.beginOverflowRecovery(ctx);
    assert.equal(harness.pendingGoalId, null);
    assert.equal(harness.recovery.phase.kind, "hostOverflowRecoveringNeedsUserStart");
    assert.deepEqual(harness.recovery.attention, {
      kind: "pending",
      reason: "recovering from context overflow",
    });
    assert.equal(harness.refreshCount, 1);
    assert.equal(harness.replay().hostOverflowCapNeedsUserReset, true);
  },
);

nodeTest("overflow without an active goal persists reset changes without showing recovery", () => {
  const ctx = { mode: "print", ui: testUi() } satisfies StatusContext;
  const paused = updateGoalStatus(createThreadGoal("ship it", null, 1), "paused").goal;
  assert.equal(paused?.status, "paused");
  for (const goal of [null, paused]) {
    const harness = createController(goal);
    harness.controller.beginOverflowRecovery(ctx);
    harness.controller.beginOverflowRecovery(ctx);
    harness.controller.persistHostOverflowUserReset(true);
    assert.equal(harness.recovery.phase.kind, "hostOverflowNeedsUserStart");
    assert.equal(harness.recovery.attention, null);
    assert.equal(harness.refreshCount, 0);
    assert.equal(harness.journal.length, 1);
    assert.equal(harness.replay().hostOverflowCapNeedsUserReset, true);

    harness.controller.persistHostOverflowUserReset(false);
    assert.equal(harness.journal.length, 2);
    assert.equal(harness.replay().hostOverflowCapNeedsUserReset, false);
  }
});
