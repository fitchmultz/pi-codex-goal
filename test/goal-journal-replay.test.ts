import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import {
  applyUsage,
  clearEntry,
  createThreadGoal,
  goalIdBefore,
  hostOverflowCapResetEntry,
  reconstructGoal,
  reconstructGoalBranch,
  runtimeUsageEntry,
  setEntry,
} from "../src/state.ts";
import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";

function journal(data: unknown) {
  return { type: "custom", customType: CUSTOM_ENTRY_TYPE, data };
}

nodeTest("journal replay accepts legacy IDs, small budgets, and Unicode objectives", () => {
  const goal = { ...createThreadGoal("😀".repeat(8_000), 123, 0), goalId: "legacy" };
  const set = setEntry(goal, "tool", 0);
  assert.deepEqual(reconstructGoal([journal(set)]), { goal, hasGoal: true });

  for (const fields of [
    { goalId: "" },
    { objective: "  " },
    { objective: `${goal.objective}x` },
    { createdAt: -1 },
    { updatedAt: 0.5 },
    { tokenBudget: 0 },
    { tokenBudget: -1 },
    { tokenBudget: 500_000.5 },
    { tokenBudget: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.equal(reconstructGoal([journal({ ...set, goal: { ...goal, ...fields } })]).goal, null);
  }
});

nodeTest("saved blocked and waiting goals require a non-empty reason", () => {
  const active = createThreadGoal("finish", null, 1);
  for (const [status, reasonKey] of [
    ["blocked", "blockedReason"],
    ["waiting", "waitingReason"],
  ] as const) {
    const goal = { ...active, status };
    const set = setEntry(goal, "tool", 1);
    assert.equal(reconstructGoal([journal(set)]).goal, null, status);
    for (const reason of ["   ", 42]) {
      assert.equal(
        reconstructGoal([journal({ ...set, goal: { ...goal, [reasonKey]: reason } })]).goal,
        null,
        status,
      );
    }
    const suspended = { ...goal, [reasonKey]: "External dependency" };
    assert.deepEqual(reconstructGoal([journal(setEntry(suspended, "tool", 1))]).goal, suspended);
  }
});

nodeTest("invalid journal sources and versions cannot claim goal ownership", () => {
  const first = createThreadGoal("First", null, 1);
  const second = createThreadGoal("Second", null, 2);
  const set = setEntry(second, "command", 2);
  const clear = clearEntry(first.goalId, "command", 2);
  const usage = runtimeUsageEntry({ ...first, usage: { tokensUsed: 10, activeSeconds: 5 } }, 2);
  const persistedFirst = journal(setEntry(first, "tool", 1));
  for (const record of [
    { ...set, source: undefined },
    { ...clear, source: undefined },
    { ...set, source: "unknown" },
    { ...set, version: 2 },
    { ...clear, version: 2 },
    { ...usage, version: 2 },
    { ...hostOverflowCapResetEntry(true, 2), version: 2 },
    { ...set, goal: { ...second, status: "blocked" } },
  ]) {
    const branch = [persistedFirst, journal(record)];
    assert.equal(goalIdBefore(branch, branch.length), first.goalId);
    assert.deepEqual(reconstructGoalBranch(branch), {
      snapshot: { goal: first, hasGoal: true },
      hostOverflowCapNeedsUserReset: false,
    });
  }

  const branch = [journal(usage), persistedFirst, journal(clear), journal(set)];
  assert.equal(goalIdBefore(branch, 1), null);
  assert.equal(goalIdBefore(branch, 3), null);
  assert.equal(goalIdBefore(branch, branch.length), second.goalId);
});

nodeTest("journal replay rejects unsafe counters and malformed reset and clear entries", () => {
  const goal = createThreadGoal("finish", null, 1);
  const set = journal(setEntry(goal, "tool", 1));
  for (const usage of [
    { tokensUsed: -1, activeSeconds: 0 },
    { tokensUsed: 0, activeSeconds: -1 },
    { tokensUsed: Number.MAX_SAFE_INTEGER + 1, activeSeconds: 0 },
    { tokensUsed: 0, activeSeconds: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    const invalid = { ...goal, usage, updatedAt: 2 };
    assert.equal(reconstructGoal([journal(setEntry(invalid, "tool", 2))]).goal, null);
    assert.deepEqual(reconstructGoal([set, journal(runtimeUsageEntry(invalid, 2))]).goal, goal);
  }
  for (const entry of [
    runtimeUsageEntry({ ...goal, updatedAt: Number.MAX_SAFE_INTEGER + 1 }, 2),
    runtimeUsageEntry({ ...goal, goalId: "" }, 2),
    clearEntry("", "command", 2),
    clearEntry(goal.goalId, "command", -1),
    hostOverflowCapResetEntry(true, 0.5),
  ]) {
    assert.deepEqual(reconstructGoalBranch([set, journal(entry)]), {
      snapshot: { goal, hasGoal: true },
      hostOverflowCapNeedsUserReset: false,
    });
  }
});

nodeTest("compact usage cannot create a goal or overwrite another goal or newer usage", () => {
  const first = createThreadGoal("First", null, 1);
  const second = createThreadGoal("Second", null, 2);
  const foreign = journal(
    runtimeUsageEntry({ ...first, updatedAt: 5, usage: { tokensUsed: 99, activeSeconds: 99 } }, 5),
  );
  assert.deepEqual(reconstructGoal([foreign]), { goal: null, hasGoal: false });

  const set = journal(setEntry(second, "tool", 2));
  assert.deepEqual(reconstructGoal([set, foreign]).goal, second);

  const current = { ...second, updatedAt: 4, usage: { tokensUsed: 11, activeSeconds: 13 } };
  const applied = journal(runtimeUsageEntry(current, 4));
  assert.deepEqual(reconstructGoal([set, applied]).goal, current);
  for (const stale of [
    { ...current, updatedAt: 3, usage: { tokensUsed: 12, activeSeconds: 13 } },
    { ...current, updatedAt: 5, usage: { tokensUsed: 10, activeSeconds: 13 } },
    { ...current, updatedAt: 5, usage: { tokensUsed: 11, activeSeconds: 12 } },
  ]) {
    assert.deepEqual(
      reconstructGoal([set, applied, journal(runtimeUsageEntry(stale, 5))]).goal,
      current,
    );
  }

  const complete = { ...current, status: "complete" as const, updatedAt: 5 };
  const late = { ...current, updatedAt: 6, usage: { tokensUsed: 50, activeSeconds: 50 } };
  assert.deepEqual(
    reconstructGoal([
      set,
      journal(setEntry(complete, "tool", 5)),
      journal(runtimeUsageEntry(late, 6)),
    ]).goal,
    complete,
  );
});

nodeTest("single-use journal streams restore goal and overflow reset independently", () => {
  const goal = createThreadGoal("finish", null, 1);
  const set = journal(setEntry(goal, "tool", 1));
  const requireReset = journal(hostOverflowCapResetEntry(true, 2));
  const clearGoal = journal(clearEntry(goal.goalId, "command", 3));
  const clearReset = journal(hostOverflowCapResetEntry(false, 4));
  assert.deepEqual(reconstructGoalBranch([set, requireReset, clearGoal].values()), {
    snapshot: { goal: null, hasGoal: false },
    hostOverflowCapNeedsUserReset: true,
  });
  assert.deepEqual(reconstructGoalBranch([set, requireReset, clearReset].values()), {
    snapshot: { goal, hasGoal: true },
    hostOverflowCapNeedsUserReset: false,
  });
});

nodeTest("compact usage cannot falsely limit a goal or reactivate a budget-limited one", () => {
  const active = createThreadGoal("finish", 10, 1);
  const set = journal(setEntry(active, "tool", 1));
  const underBudget = journal(
    runtimeUsageEntry(
      {
        ...active,
        status: "budgetLimited",
        usage: { tokensUsed: 9, activeSeconds: 1 },
        updatedAt: 2,
      },
      2,
    ),
  );
  assert.deepEqual(reconstructGoal([set, underBudget]).goal, active);

  const limited = applyUsage(active, 10, 1).goal;
  assert.ok(limited);
  const reopen = journal(
    runtimeUsageEntry(
      {
        ...limited,
        status: "active",
        usage: { tokensUsed: 11, activeSeconds: 2 },
      },
      limited.updatedAt,
    ),
  );
  assert.deepEqual(
    reconstructGoal([set, journal(runtimeUsageEntry(limited, limited.updatedAt)), reopen]).goal,
    limited,
  );
});
