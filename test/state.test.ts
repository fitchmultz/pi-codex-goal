import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import {
  applyUsage,
  createGoal,
  createThreadGoal,
  goalWithLiveUsage,
  parseTokenBudgetPolicy,
  replaceGoal,
  updateGoalStatus,
} from "../src/state.ts";

nodeTest("creating and replacing goals enforce objective and default budget limits", () => {
  for (const set of [
    (objective: string, budget?: number) => createGoal(null, objective, budget),
    replaceGoal,
  ]) {
    for (const objective of ["   ", "😀".repeat(8_001)]) {
      assert.equal(set(objective).ok, false);
    }
    assert.equal(set("😀".repeat(8_000)).ok, true);
    assert.equal(set("ship it").goal?.tokenBudget, null);
    assert.partialDeepStrictEqual(set(" ship it ", 500_000), {
      ok: true,
      goal: { objective: "ship it", status: "active", tokenBudget: 500_000 },
    });
    for (const budget of [499_999, 500_000.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(set("ship it", budget).ok, false, `budget ${budget}`);
    }
  }
});

nodeTest("token budget policy accepts a positive safe integer or disabled", () => {
  assert.equal(parseTokenBudgetPolicy(undefined), 500_000);
  assert.equal(parseTokenBudgetPolicy("1"), 1);
  assert.equal(parseTokenBudgetPolicy("disabled"), "disabled");
  for (const value of ["", "0", "1.5", "1e6", "unlimited", "9007199254740992"]) {
    assert.throws(
      () => parseTokenBudgetPolicy(value),
      /must be a positive safe integer or disabled/,
    );
  }
});

nodeTest("creating a goal cannot replace one that is not complete", () => {
  const active = createThreadGoal("finish", 10, 1);
  const paused = updateGoalStatus(active, "paused").goal;
  const limited = applyUsage(active, 10, 0).goal;
  const complete = updateGoalStatus(active, "complete").goal;
  assert.ok(paused && limited && complete);
  for (const current of [active, paused, limited]) {
    assert.partialDeepStrictEqual(createGoal(current, "next"), { ok: false, goal: current });
  }
  const replaced = createGoal(complete, "next");
  assert.partialDeepStrictEqual(replaced, {
    ok: true,
    goal: { objective: "next", status: "active" },
  });
  assert.notEqual(replaced.goal?.goalId, complete.goalId);
});

nodeTest("pause and resume change state once, and completion never reopens", () => {
  const active = createThreadGoal("finish", null, 1);
  const paused = updateGoalStatus(active, "paused");
  assert.equal(paused.goal?.status, "paused");
  assert.equal(updateGoalStatus(paused.goal, "paused").ok, false);

  const resumed = updateGoalStatus(paused.goal, "active");
  assert.equal(resumed.goal?.status, "active");
  assert.equal(updateGoalStatus(resumed.goal, "active").ok, false);

  const completed = updateGoalStatus(resumed.goal, "complete");
  assert.equal(completed.goal?.status, "complete");
  assert.equal(updateGoalStatus(completed.goal, "complete").ok, true);
  for (const status of ["active", "paused"] as const) {
    assert.partialDeepStrictEqual(updateGoalStatus(completed.goal, status), {
      ok: false,
      goal: { status: "complete" },
    });
  }
});

nodeTest("usage accumulates to the budget boundary and survives completion", () => {
  const active = createThreadGoal("finish", 10, 1);
  const first = applyUsage(active, 4, 3);
  assert.equal(first.crossedBudget, false);
  const limited = applyUsage(first.goal, 6, 5);
  assert.partialDeepStrictEqual(limited, {
    crossedBudget: true,
    goal: { status: "budgetLimited", usage: { tokensUsed: 10, activeSeconds: 8 } },
  });
  for (const status of ["paused", "active"] as const) {
    assert.equal(updateGoalStatus(limited.goal, status).goal?.status, "budgetLimited");
  }
  assert.partialDeepStrictEqual(updateGoalStatus(limited.goal, "complete"), {
    ok: true,
    goal: { status: "complete", usage: { tokensUsed: 10, activeSeconds: 8 } },
  });
});

nodeTest(
  "live usage rounds down elapsed seconds and saturates without changing stored usage",
  () => {
    const current = createThreadGoal("finish", null, 1);
    current.usage.activeSeconds = Number.MAX_SAFE_INTEGER - 11;

    assert.equal(
      goalWithLiveUsage(current, current.goalId, 1_000, 11_250)?.usage.activeSeconds,
      Number.MAX_SAFE_INTEGER - 1,
    );
    assert.equal(
      goalWithLiveUsage(current, current.goalId, 1_000, 16_000)?.usage.activeSeconds,
      Number.MAX_SAFE_INTEGER,
    );
    assert.equal(current.usage.activeSeconds, Number.MAX_SAFE_INTEGER - 11);
  },
);
