import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { RUNTIME_PERSIST_INTERVAL_MS } from "../src/runtime-config.ts";
import { createThreadGoal, reconstructGoal, setEntry } from "../src/state.ts";
import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import { isRecord } from "../src/validation.ts";
import {
  assistantMessage,
  countGoalSetEntries,
  countGoalUsageEntries,
  createRuntimeHarness,
  emitToolExecutionEnd,
  sessionBeforeCompactEvent,
  sessionCompactEvent,
  sessionShutdownEvent,
  type RuntimeHarness,
} from "./support/runtime-harness.ts";

async function reachBudgetLimit(harness: RuntimeHarness): Promise<string> {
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
  return goalId;
}

nodeTest(
  "runtime persistence coalesces within the interval and flushes on interval, turn_end, compaction, and shutdown",
  async (t) => {
    await t.test("interval coalescing and turn_end flush", async (st) => {
      st.mock.timers.enable({ apis: ["Date"], now: 1_000 });
      const harness = await createRuntimeHarness();
      await harness.runCommand("ship it");
      const goalId = harness.snapshot().goal?.goalId;
      assert.ok(goalId !== undefined && goalId.length > 0);
      assert.equal(countGoalSetEntries(harness.entries, goalId), 1);

      await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
      for (let index = 0; index < 2; index += 1) {
        st.mock.timers.tick(2_000);
        await emitToolExecutionEnd(harness);
      }
      assert.equal(countGoalSetEntries(harness.entries, goalId), 1);
      assert.equal(countGoalUsageEntries(harness.entries, goalId), 0);
      assert.match(harness.footerStatuses.at(-1) ?? "", /Pursuing goal/);

      st.mock.timers.tick(RUNTIME_PERSIST_INTERVAL_MS);
      await emitToolExecutionEnd(harness);
      assert.equal(countGoalSetEntries(harness.entries, goalId), 1);
      assert.equal(countGoalUsageEntries(harness.entries, goalId), 1);
      assert.equal(
        harness.snapshot().goal?.usage.activeSeconds,
        Math.floor((4_000 + RUNTIME_PERSIST_INTERVAL_MS) / 1_000),
      );

      for (let index = 0; index < 3; index += 1) {
        st.mock.timers.tick(2_000);
        await emitToolExecutionEnd(harness);
      }
      assert.equal(countGoalSetEntries(harness.entries, goalId), 1);
      assert.equal(countGoalUsageEntries(harness.entries, goalId), 1);

      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex: 0,
        message: assistantMessage("toolUse", { input: 10, output: 2 }),
        toolResults: [],
      });

      assert.equal(countGoalSetEntries(harness.entries, goalId), 1);
      assert.equal(countGoalUsageEntries(harness.entries, goalId), 2);
      const goal = harness.snapshot().goal;
      assert.equal(goal?.usage.tokensUsed, 12);
      assert.equal(
        goal.usage.activeSeconds,
        Math.floor((10_000 + RUNTIME_PERSIST_INTERVAL_MS) / 1_000),
      );
    });

    for (const boundary of ["session_before_compact", "session_shutdown"] as const) {
      await t.test(`flushes pending usage on ${boundary}`, async (st) => {
        st.mock.timers.enable({ apis: ["Date"], now: 1_000 });
        const harness = await createRuntimeHarness();
        await harness.runCommand("ship it");
        const goalId = harness.snapshot().goal?.goalId;
        assert.ok(goalId !== undefined && goalId.length > 0);

        await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
        st.mock.timers.tick(4_000);
        await emitToolExecutionEnd(harness);
        assert.equal(countGoalUsageEntries(harness.entries, goalId), 0);

        await harness.emit(
          boundary,
          boundary === "session_before_compact"
            ? sessionBeforeCompactEvent()
            : sessionShutdownEvent(),
        );

        assert.equal(countGoalSetEntries(harness.entries, goalId), 1);
        assert.equal(countGoalUsageEntries(harness.entries, goalId), 1);
        assert.equal(harness.snapshot().goal?.usage.activeSeconds, 4);
      });
    }
  },
);

nodeTest("subsecond tool time survives turns without charging the gap", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });

  for (let index = 0; index < 4; index += 1) {
    t.mock.timers.tick(750);
    await emitToolExecutionEnd(harness);
    if (index === 1) {
      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex: 0,
        message: assistantMessage("toolUse", { input: 0, output: 0 }),
        toolResults: [],
      });
      t.mock.timers.tick(1_750);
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
});

nodeTest(
  "a paused goal with saturated usage survives branch and lone-snapshot replay",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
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

    await harness.reloadSession();
    for (let turnIndex = 0; turnIndex < 2; turnIndex += 1) {
      await harness.emit("turn_start", { type: "turn_start", turnIndex, timestamp: Date.now() });
      t.mock.timers.tick(1_000);
      await harness.emit("turn_end", {
        type: "turn_end",
        turnIndex,
        message: assistantMessage("stop", { input: 1, output: 0 }),
        toolResults: [],
      });
    }
    await harness.runCommand("pause");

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

nodeTest(
  "unchanged non-active goals append no entries or idle time on compaction or shutdown",
  async (t) => {
    const cases = [
      { status: "complete", boundary: "compaction", expectedSets: 2, expectedUsages: 0 },
      { status: "paused", boundary: "compaction", expectedSets: 2, expectedUsages: 0 },
      { status: "budgetLimited", boundary: "compaction", expectedSets: 1, expectedUsages: 1 },
      { status: "budgetLimited", boundary: "shutdown", expectedSets: 1, expectedUsages: 1 },
    ] as const;

    for (const testCase of cases) {
      await t.test(`${testCase.status} on ${testCase.boundary}`, async (st) => {
        st.mock.timers.enable({ apis: ["Date"], now: 1_000 });
        const harness = await createRuntimeHarness();
        let goalId: string | undefined;
        if (testCase.status === "budgetLimited") {
          goalId = await reachBudgetLimit(harness);
        } else {
          await harness.runCommand("ship it");
          goalId = harness.snapshot().goal?.goalId;
          if (testCase.status === "complete") {
            await harness.runTool("update_goal", { status: "complete" });
          } else {
            await harness.runCommand("pause");
          }
        }
        assert.ok(goalId !== undefined && goalId.length > 0);
        const before = harness.snapshot().goal;
        assert.equal(before?.status, testCase.status);
        const entryCountBefore = harness.entries.length;
        assert.equal(countGoalSetEntries(harness.entries, goalId), testCase.expectedSets);
        assert.equal(countGoalUsageEntries(harness.entries, goalId), testCase.expectedUsages);

        st.mock.timers.tick(60_000);
        if (testCase.boundary === "compaction") {
          await harness.emit("session_before_compact", sessionBeforeCompactEvent());
          await harness.emit("session_compact", sessionCompactEvent());
        } else {
          await harness.emit("session_shutdown", sessionShutdownEvent());
        }

        assert.equal(harness.entries.length, entryCountBefore);
        assert.deepEqual(harness.snapshot().goal, before);
        assert.equal(countGoalSetEntries(harness.entries, goalId), testCase.expectedSets);
        assert.equal(countGoalUsageEntries(harness.entries, goalId), testCase.expectedUsages);
      });
    }
  },
);

nodeTest(
  "create_goal replacement rules enforce non-complete protection and allow explicit or post-complete creation",
  async (t) => {
    const cases = [
      {
        name: "replace_existing without an existing goal",
        setup: "none",
        params: { objective: "new objective", replace_existing: true },
        expectObjective: "new objective",
      },
      {
        name: "replaces a completed goal without replace_existing",
        setup: "complete",
        params: { objective: "next objective" },
        expectObjective: "next objective",
      },
      {
        name: "explicitly replaces a non-complete goal",
        setup: "active",
        params: { objective: "replacement", replace_existing: true },
        expectObjective: "replacement",
      },
    ] as const;

    for (const testCase of cases) {
      await t.test(testCase.name, async () => {
        const harness = await createRuntimeHarness();
        let previousGoalId: string | undefined;
        if (testCase.setup !== "none") {
          await harness.runCommand("ship it");
          previousGoalId = harness.snapshot().goal?.goalId;
          if (testCase.setup === "complete") {
            await harness.runTool("update_goal", { status: "complete" });
          }
        }

        const created = await harness.runTool("create_goal", testCase.params);
        assert.ok(isRecord(created.details) && isRecord(created.details["goal"]));
        assert.equal(created.details["goal"]["objective"], testCase.expectObjective);
        assert.equal(harness.snapshot().goal?.objective, testCase.expectObjective);
        assert.equal(harness.snapshot().goal?.status, "active");
        if (previousGoalId !== undefined) {
          assert.notEqual(harness.snapshot().goal?.goalId, previousGoalId);
        }
      });
    }

    await t.test("rejects replacing a non-complete goal without replace_existing", async () => {
      const harness = await createRuntimeHarness();
      await harness.runCommand("ship it");
      await assert.rejects(
        () => harness.runTool("create_goal", { objective: "duplicate" }),
        /already has a non-complete goal/,
      );
    });
  },
);
