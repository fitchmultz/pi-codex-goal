import assert from "node:assert/strict";
import { Value } from "typebox/value";
import { isRecord } from "../src/validation.ts";
import { test as nodeTest } from "node:test";

import { RUNTIME_PERSIST_INTERVAL_MS } from "../src/runtime-config.ts";
import { reconstructGoal, createThreadGoal, runtimeUsageEntry, setEntry } from "../src/state.ts";
import { CUSTOM_ENTRY_TYPE, goalCustomEntrySchema } from "../src/types.ts";
import {
  assistantMessage,
  countGoalSetEntries,
  countGoalUsageEntries,
  createRuntimeHarness,
  emitToolExecutionEnd,
  sessionBeforeCompactEvent,
  sessionCompactEvent,
  sessionShutdownEvent,
} from "./support/runtime-harness.ts";

nodeTest("duplicate update_goal complete appends only one complete entry", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");

  await harness.runTool("update_goal", { status: "complete" });
  await harness.runTool("update_goal", { status: "complete" });

  const completeSetEntries = harness.entries.filter((entry) => {
    return (
      entry.type === "custom" &&
      entry.customType === CUSTOM_ENTRY_TYPE &&
      Value.Check(goalCustomEntrySchema, entry.data) &&
      entry.data.kind === "set" &&
      entry.data.goal.status === "complete"
    );
  });
  assert.equal(completeSetEntries.length, 1);
  assert.equal(harness.snapshot().goal?.status, "complete");
});

nodeTest("compaction after complete does not append duplicate runtime entries", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  await harness.runTool("update_goal", { status: "complete" });
  const entryCountAfterComplete = harness.entries.length;

  await harness.emit("session_before_compact", sessionBeforeCompactEvent());
  await harness.emit("session_compact", sessionCompactEvent());

  assert.equal(harness.entries.length, entryCountAfterComplete);
  assert.equal(harness.snapshot().goal?.status, "complete");
});

nodeTest(
  "repeated tool_execution_end events coalesce runtime persistence when usage is unchanged",
  async () => {
    const originalNow = Date.now;
    let now = 1_000;
    Date.now = () => now;
    try {
      const harness = await createRuntimeHarness();
      await harness.runCommand("ship it");
      const goalId = harness.snapshot().goal?.goalId;
      assert.ok(goalId !== undefined && goalId.length > 0);
      const initialSetEntries = countGoalSetEntries(harness.entries, goalId);
      assert.equal(initialSetEntries, 1);

      await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });

      for (let index = 0; index < 5; index += 1) {
        now += 2_000;
        await emitToolExecutionEnd(harness);
      }

      assert.equal(countGoalSetEntries(harness.entries, goalId), initialSetEntries);
      assert.match(harness.footerStatuses.at(-1) ?? "", /Pursuing goal/);
    } finally {
      Date.now = originalNow;
    }
  },
);

nodeTest("subsecond tool time survives turns without charging the gap", async () => {
  const originalNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });

    for (let index = 0; index < 4; index += 1) {
      now += 750;
      await emitToolExecutionEnd(harness);
      if (index === 1) {
        await harness.emit("turn_end", {
          type: "turn_end",
          turnIndex: 0,
          message: assistantMessage("toolUse", { input: 0, output: 0 }),
          toolResults: [],
        });
        now += 1_750;
        await harness.emit("turn_start", { type: "turn_start", turnIndex: 1, timestamp: 2 });
      }
    }

    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 1,
      message: assistantMessage("stop", { input: 0, output: 0 }),
      toolResults: [],
    });

    assert.equal(harness.snapshot().goal?.usage.activeSeconds, 3);
  } finally {
    Date.now = originalNow;
  }
});

nodeTest("turn_end flushes coalesced runtime usage to session entries", async () => {
  const originalNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    const goalId = harness.snapshot().goal?.goalId;
    assert.ok(goalId !== undefined && goalId.length > 0);

    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
    now += 5_000;
    await emitToolExecutionEnd(harness);
    assert.equal(countGoalSetEntries(harness.entries, goalId), 1);

    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: assistantMessage("toolUse", { input: 10, output: 2 }),
      toolResults: [],
    });

    assert.equal(countGoalSetEntries(harness.entries, goalId), 1);
    assert.equal(countGoalUsageEntries(harness.entries, goalId), 1);
    const goal = harness.snapshot().goal;
    assert.equal(goal?.usage.tokensUsed, 12);
    assert.equal(goal.usage.activeSeconds, 5);
  } finally {
    Date.now = originalNow;
  }
});

nodeTest("session_shutdown flushes pending runtime usage", async () => {
  const originalNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    const goalId = harness.snapshot().goal?.goalId;
    assert.ok(goalId !== undefined && goalId.length > 0);

    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
    now += 4_000;
    await emitToolExecutionEnd(harness);
    assert.equal(countGoalSetEntries(harness.entries, goalId), 1);

    await harness.emit("session_shutdown", sessionShutdownEvent());

    assert.equal(countGoalSetEntries(harness.entries, goalId), 1);
    assert.equal(countGoalUsageEntries(harness.entries, goalId), 1);
    const goal = harness.snapshot().goal;
    assert.equal(goal?.usage.activeSeconds, 4);
  } finally {
    Date.now = originalNow;
  }
});

nodeTest(
  "runtime persistence interval flush appends one entry then coalesces until turn_end",
  async () => {
    const originalNow = Date.now;
    let now = 1_000;
    Date.now = () => now;
    try {
      const harness = await createRuntimeHarness();
      await harness.runCommand("ship it");
      const goalId = harness.snapshot().goal?.goalId;
      assert.ok(goalId !== undefined && goalId.length > 0);
      const initialSetEntries = countGoalSetEntries(harness.entries, goalId);
      assert.equal(initialSetEntries, 1);

      await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });

      now += RUNTIME_PERSIST_INTERVAL_MS + 1_000;
      await emitToolExecutionEnd(harness);

      assert.equal(countGoalSetEntries(harness.entries, goalId), initialSetEntries);
      assert.equal(countGoalUsageEntries(harness.entries, goalId), 1);
      const afterIntervalFlush = harness.snapshot().goal;
      assert.equal(
        afterIntervalFlush?.usage.activeSeconds,
        Math.floor((RUNTIME_PERSIST_INTERVAL_MS + 1_000) / 1_000),
      );

      for (let index = 0; index < 3; index += 1) {
        now += 2_000;
        await emitToolExecutionEnd(harness);
      }

      assert.equal(countGoalSetEntries(harness.entries, goalId), initialSetEntries);
      assert.equal(countGoalUsageEntries(harness.entries, goalId), 1);

      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex: 0,
        message: assistantMessage("toolUse", { input: 10, output: 2 }),
        toolResults: [],
      });

      assert.equal(countGoalSetEntries(harness.entries, goalId), initialSetEntries);
      assert.equal(countGoalUsageEntries(harness.entries, goalId), 2);
      const goal = harness.snapshot().goal;
      assert.equal(goal?.usage.tokensUsed, 12);
      assert.equal(
        goal.usage.activeSeconds,
        Math.floor((RUNTIME_PERSIST_INTERVAL_MS + 1_000 + 6_000) / 1_000),
      );
    } finally {
      Date.now = originalNow;
    }
  },
);

nodeTest(
  "reconstructGoal uses the latest snapshot across dense legacy and coalesced entries",
  () => {
    const goal = createThreadGoal("ship it", 100);
    const denseEntries = Array.from({ length: 20 }, (_, index) => ({
      type: "custom" as const,
      customType: CUSTOM_ENTRY_TYPE,
      data: setEntry(
        {
          ...goal,
          usage: { tokensUsed: index + 1, activeSeconds: index },
          updatedAt: goal.updatedAt + index,
        },
        "runtime",
        goal.updatedAt + index,
      ),
    }));
    const coalescedEntry = {
      type: "custom" as const,
      customType: CUSTOM_ENTRY_TYPE,
      data: runtimeUsageEntry(
        {
          ...goal,
          usage: { tokensUsed: 99, activeSeconds: 42 },
          status: "active",
          updatedAt: goal.updatedAt + 100,
        },
        goal.updatedAt + 100,
      ),
    };

    const reconstructed = reconstructGoal([...denseEntries, coalescedEntry]).goal;
    assert.ok(reconstructed);
    assert.equal(reconstructed.tokenBudget, 100);
    assert.equal(reconstructed.usage.tokensUsed, 99);
    assert.equal(reconstructed.usage.activeSeconds, 42);
  },
);

nodeTest(
  "a paused goal with saturated usage survives branch and lone-snapshot replay",
  async () => {
    const harness = await createRuntimeHarness();
    const max = Number.MAX_SAFE_INTEGER;
    const active = createThreadGoal("ship it");
    active.usage = { tokensUsed: max, activeSeconds: max - 1 };
    harness.entries.push({
      type: "custom",
      id: "entry-max-usage",
      parentId: null,
      timestamp: new Date(0).toISOString(),
      customType: CUSTOM_ENTRY_TYPE,
      data: setEntry(active, "runtime"),
    });

    const originalNow = Date.now;
    let now = originalNow();
    Date.now = () => now;
    try {
      await harness.reloadSession();
      for (let turnIndex = 0; turnIndex < 2; turnIndex += 1) {
        await harness.emit("turn_start", { type: "turn_start", turnIndex, timestamp: now });
        now += 1_000;
        await harness.emit("turn_end", {
          type: "turn_end",
          turnIndex,
          message: assistantMessage("stop", { input: 1, output: 0 }),
          toolResults: [],
        });
      }
      await harness.runCommand("pause");
    } finally {
      Date.now = originalNow;
    }

    const pausedEntry = harness.entries.at(-1);
    assert.ok(pausedEntry);
    const restored = reconstructGoal([pausedEntry]).goal;
    assert.equal(restored?.status, "paused");
    assert.equal(restored.goalId, active.goalId);
    assert.deepEqual(restored.usage, { tokensUsed: max, activeSeconds: max });
    assert.deepEqual(harness.snapshot().goal, restored);

    await harness.reloadSession("reload");
    const { details } = await harness.runTool("get_goal", {});
    assert.ok(isRecord(details) && isRecord(details["goal"]));
    assert.equal(details["goal"]["status"], "paused");
    assert.equal(details["goal"]["tokensUsed"], max);
    assert.equal(details["goal"]["timeUsedSeconds"], max);
  },
);

nodeTest("compaction with unchanged paused goal appends no new entry", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  await harness.runCommand("pause");
  const goalId = harness.snapshot().goal?.goalId;
  assert.ok(goalId !== undefined && goalId.length > 0);
  const entryCountAfterPause = harness.entries.length;

  await harness.emit("session_before_compact", sessionBeforeCompactEvent());
  await harness.emit("session_compact", sessionCompactEvent());

  assert.equal(harness.entries.length, entryCountAfterPause);
  assert.equal(harness.snapshot().goal?.status, "paused");
  assert.equal(countGoalSetEntries(harness.entries, goalId), 2);
});

nodeTest("compaction with unchanged budgetLimited goal appends no new entry", async () => {
  const originalNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    const harness = await createRuntimeHarness();
    await harness.runTool("create_goal", { objective: "ship it", token_budget: 500_000 });
    const goalId = harness.snapshot().goal?.goalId;
    assert.ok(goalId !== undefined && goalId.length > 0);

    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: assistantMessage("stop", { input: 499_998, output: 3 }),
      toolResults: [],
    });

    const goal = harness.snapshot().goal;
    assert.equal(goal?.status, "budgetLimited");
    assert.equal(goal.usage.tokensUsed, 500_001);
    const activeSecondsAtBudgetLimit = goal.usage.activeSeconds;
    const entryCountAfterBudgetLimit = harness.entries.length;
    const setEntriesAfterBudgetLimit = countGoalSetEntries(harness.entries, goalId);
    const usageEntriesAfterBudgetLimit = countGoalUsageEntries(harness.entries, goalId);
    assert.equal(setEntriesAfterBudgetLimit, 1);
    assert.equal(usageEntriesAfterBudgetLimit, 1);

    now += 60_000;

    await harness.emit("session_before_compact", sessionBeforeCompactEvent());
    await harness.emit("session_compact", sessionCompactEvent());

    assert.equal(harness.entries.length, entryCountAfterBudgetLimit);
    assert.equal(harness.snapshot().goal?.status, "budgetLimited");
    assert.equal(countGoalSetEntries(harness.entries, goalId), setEntriesAfterBudgetLimit);
    assert.equal(countGoalUsageEntries(harness.entries, goalId), usageEntriesAfterBudgetLimit);
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 500_001);
    assert.equal(harness.snapshot().goal?.usage.activeSeconds, activeSecondsAtBudgetLimit);
  } finally {
    Date.now = originalNow;
  }
});

nodeTest("session_shutdown with unchanged budgetLimited goal appends no new entry", async () => {
  const originalNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    const harness = await createRuntimeHarness();
    await harness.runTool("create_goal", { objective: "ship it", token_budget: 500_000 });
    const goalId = harness.snapshot().goal?.goalId;
    assert.ok(goalId !== undefined && goalId.length > 0);

    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: assistantMessage("stop", { input: 499_998, output: 3 }),
      toolResults: [],
    });

    const goal = harness.snapshot().goal;
    assert.equal(goal?.status, "budgetLimited");
    assert.equal(goal.usage.tokensUsed, 500_001);
    const activeSecondsAtBudgetLimit = goal.usage.activeSeconds;
    const entryCountAfterBudgetLimit = harness.entries.length;
    const setEntriesAfterBudgetLimit = countGoalSetEntries(harness.entries, goalId);
    const usageEntriesAfterBudgetLimit = countGoalUsageEntries(harness.entries, goalId);
    assert.equal(setEntriesAfterBudgetLimit, 1);
    assert.equal(usageEntriesAfterBudgetLimit, 1);

    now += 60_000;

    await harness.emit("session_shutdown", sessionShutdownEvent());

    assert.equal(harness.entries.length, entryCountAfterBudgetLimit);
    assert.equal(harness.snapshot().goal?.status, "budgetLimited");
    assert.equal(countGoalSetEntries(harness.entries, goalId), setEntriesAfterBudgetLimit);
    assert.equal(countGoalUsageEntries(harness.entries, goalId), usageEntriesAfterBudgetLimit);
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 500_001);
    assert.equal(harness.snapshot().goal?.usage.activeSeconds, activeSecondsAtBudgetLimit);
  } finally {
    Date.now = originalNow;
  }
});

nodeTest(
  "create_goal creates a new goal when explicit replacement is requested without an existing goal",
  async () => {
    const harness = await createRuntimeHarness();

    const created = await harness.runTool("create_goal", {
      objective: "new objective",
      replace_existing: true,
    });
    assert.ok(isRecord(created.details) && isRecord(created.details["goal"]));

    assert.equal(created.details["goal"]["objective"], "new objective");
    assert.equal(harness.snapshot().goal?.objective, "new objective");
    assert.equal(harness.snapshot().goal?.status, "active");
  },
);

nodeTest("create_goal replaces a completed goal", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  const completedGoalId = harness.snapshot().goal?.goalId;
  await harness.runTool("update_goal", { status: "complete" });

  const created = await harness.runTool("create_goal", { objective: "next objective" });
  assert.ok(isRecord(created.details) && isRecord(created.details["goal"]));

  assert.equal(created.details["goal"]["objective"], "next objective");
  assert.equal(harness.snapshot().goal?.status, "active");
  assert.notEqual(harness.snapshot().goal?.goalId, completedGoalId);
});

nodeTest("create_goal can explicitly replace a non-complete goal", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  const originalGoalId = harness.snapshot().goal?.goalId;

  const created = await harness.runTool("create_goal", {
    objective: "replacement",
    replace_existing: true,
  });
  assert.ok(isRecord(created.details) && isRecord(created.details["goal"]));

  assert.equal(created.details["goal"]["objective"], "replacement");
  assert.equal(harness.snapshot().goal?.status, "active");
  assert.notEqual(harness.snapshot().goal?.goalId, originalGoalId);
});

nodeTest("failed create_goal throws so pi marks the tool result as an error", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");

  await assert.rejects(
    () => harness.runTool("create_goal", { objective: "duplicate" }),
    /already has a non-complete goal/,
  );
});
