import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import {
  formatBudget,
  formatDuration,
  formatFooterStatus,
  formatGoalSummary,
  formatTokenValue,
} from "../src/format.ts";
import { applyUsage, createThreadGoal, updateGoalStatus } from "../src/state.ts";

nodeTest("goal status shows exact token counts, compact totals, and a copy command", () => {
  const goal = {
    ...createThreadGoal("finish", 2_000_000, 1),
    usage: { tokensUsed: 123_456, activeSeconds: 3_661 },
  };
  assert.equal(formatDuration(goal.usage.activeSeconds), "1h 1m");
  assert.equal(formatBudget(goal), "123K (123,456)/2M (2,000,000) tokens");
  assert.equal(formatFooterStatus(goal), "Pursuing goal (123K / 2M)");
  const paused = updateGoalStatus(goal, "paused").goal;
  const limited = applyUsage(goal, 2_000_000, 0).goal;
  const complete = updateGoalStatus(goal, "complete").goal;
  for (const snapshot of [goal, paused, limited, complete]) {
    assert.match(formatGoalSummary(snapshot), /Hint: .*\/goal copy/);
  }
  assert.match(formatGoalSummary(goal), /Objective: finish/);
  assert.match(formatGoalSummary(goal), /Tokens used: 123K \(123,456\)/);
  assert.match(formatGoalSummary(goal), /Token budget: 2M \(2,000,000\)/);
  assert.equal(formatTokenValue(12_345), "12,345");
  assert.equal(formatTokenValue(1_234_567_890), "1.23B (1,234,567,890)");
});
