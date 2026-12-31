import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { planGoalTransition, reloadGoalRuntimeEffects } from "../src/goal-transition.ts";
import { applyUsage, createThreadGoal, updateGoalStatus } from "../src/state.ts";

nodeTest("a clock rewind neither subtracts usage nor rewinds goal timestamps", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 90_000 });
  const current = {
    ...createThreadGoal("ship it", null, 100),
    usage: { tokensUsed: 10, activeSeconds: 5 },
  };
  const { goal: nextGoal } = applyUsage(current, 42, -10);
  assert.ok(nextGoal);
  const accounted = planGoalTransition(current, { kind: "runtime_accounting", nextGoal });
  assert.equal(accounted.persist, "defer");
  assert.partialDeepStrictEqual(accounted.nextGoal, {
    usage: { tokensUsed: 52, activeSeconds: 5 },
    updatedAt: 100,
  });
  const paused = planGoalTransition(nextGoal, { kind: "abort_pause" }).nextGoal;
  assert.equal(paused?.updatedAt, 100);
  assert.equal(planGoalTransition(paused, { kind: "resume_active" }).nextGoal?.updatedAt, 100);
  for (const status of ["paused", "blocked", "waiting", "complete"] as const) {
    assert.equal(updateGoalStatus(nextGoal, status, "review").goal?.updatedAt, 100, status);
  }
});

nodeTest("pause and resume use wall time and allow accounting in the resume second", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100_000 });
  const current = createThreadGoal("ship it", 10, 99);
  for (const request of [
    { kind: "abort_pause" },
    { kind: "recovery_pause", recoveryReason: "context overflow" },
    { kind: "recovery_shutdown_pause", recoveryReason: "shutdown" },
  ] as const) {
    const paused = planGoalTransition(current, request);
    assert.equal(paused.persist, "set");
    assert.deepEqual(paused.nextGoal, { ...current, status: "paused", updatedAt: 100 });
  }

  const paused = planGoalTransition(current, { kind: "abort_pause" }).nextGoal;
  t.mock.timers.tick(1_000);
  const resumed = planGoalTransition(paused, { kind: "resume_active" });
  assert.deepEqual(resumed.nextGoal, { ...current, updatedAt: 101 });
  const { goal: nextGoal } = applyUsage(resumed.nextGoal, 1, 0);
  assert.ok(nextGoal);
  const accounted = planGoalTransition(resumed.nextGoal, { kind: "runtime_accounting", nextGoal });
  assert.partialDeepStrictEqual(accounted.nextGoal, { usage: { tokensUsed: 1 }, updatedAt: 101 });
});

nodeTest("budget crossing changes a deferred usage update into an immediate save", () => {
  const goal = createThreadGoal("ship it", 10, 1);
  const first = applyUsage(goal, 9, 0).goal;
  assert.ok(first);
  assert.equal(
    planGoalTransition(goal, { kind: "runtime_accounting", nextGoal: first }).persist,
    "defer",
  );

  const limited = applyUsage(first, 1, 1).goal;
  assert.ok(limited);
  assert.partialDeepStrictEqual(
    planGoalTransition(first, { kind: "runtime_accounting", nextGoal: limited }),
    {
      persist: "set",
      nextGoal: { status: "budgetLimited", usage: { tokensUsed: 10, activeSeconds: 1 } },
    },
  );
});

nodeTest(
  "branch reload preserves only accounting and recovery that still belong to the goal",
  () => {
    const active = createThreadGoal("ship it", null, 1);
    const paused = updateGoalStatus(active, "paused").goal;
    assert.deepEqual(reloadGoalRuntimeEffects(active.goalId, active), [
      { type: "clearContinuation" },
    ]);
    assert.deepEqual(reloadGoalRuntimeEffects(active.goalId, paused), [
      { type: "clearContinuation" },
      { type: "clearActiveAccounting" },
    ]);
    assert.deepEqual(
      reloadGoalRuntimeEffects(active.goalId, createThreadGoal("new goal", null, 2)),
      [{ type: "clearContinuation" }, { type: "resetRecovery" }],
    );
  },
);
