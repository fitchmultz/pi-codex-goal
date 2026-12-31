import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { CONTINUATION_RETRY_MS } from "../src/runtime-config.ts";
import {
  createRuntimeHarness,
  emitPersistentAssistantError,
  sessionBeforeCompactEvent,
  sessionCompactEvent,
} from "./support/runtime-harness.ts";
import {
  emitPendingRecoveryShutdown,
  givenPendingOverflowRecovery,
  givenPendingRecoveryWithStaleQueuedAbort,
  givenPendingTransientRecovery,
  replaceHarnessBranchWithGoal,
} from "./support/scenarios.ts";

for (const kind of ["transient", "overflow"] as const) {
  nodeTest(
    `pending ${kind} shutdown persists paused goal with resume guidance and blocks auto-continue on session_start and session_tree`,
    async () => {
      const harness =
        kind === "overflow"
          ? await givenPendingOverflowRecovery()
          : await givenPendingTransientRecovery();
      await emitPendingRecoveryShutdown(harness, kind);

      harness.clearSentMessages();
      await harness.emit("session_start", { type: "session_start", reason: "startup" });
      assert.equal(harness.snapshot().goal?.status, "paused");
      assert.equal(harness.sentMessages.length, 0);

      await harness.emit("session_tree", { type: "session_tree" });
      assert.equal(harness.snapshot().goal?.status, "paused");
      assert.equal(harness.sentMessages.length, 0);
    },
  );

  nodeTest(
    `pending ${kind} shutdown with stale queued abort pauses before session_tree`,
    async () => {
      const { harness } = await givenPendingRecoveryWithStaleQueuedAbort(kind);

      harness.clearSentMessages();
      await harness.emit("session_tree", { type: "session_tree" });

      assert.equal(harness.snapshot().goal?.status, "paused");
      assert.equal(harness.sentMessages.length, 0);
    },
  );

  nodeTest(
    `session_tree keeps same-goal pending ${kind} recovery suppressed and clears it when switching to another active goal`,
    async () => {
      const harness =
        kind === "overflow"
          ? await givenPendingOverflowRecovery("goal A")
          : await givenPendingTransientRecovery("goal A");
      const goalAId = harness.snapshot().goal?.goalId;
      assert.ok(goalAId !== undefined && goalAId.length > 0);
      assert.match(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);

      await harness.emit("session_tree", { type: "session_tree" });
      assert.equal(harness.snapshot().goal?.goalId, goalAId);
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);
      if (kind === "transient") {
        assert.match(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);
      }

      const goalB = replaceHarnessBranchWithGoal(harness, "goal B");
      assert.notEqual(goalB.goalId, goalAId);

      harness.footerStatuses.length = 0;
      harness.clearSentMessages();
      await harness.emit("session_tree", { type: "session_tree" });

      const goal = harness.snapshot().goal;
      assert.equal(goal?.goalId, goalB.goalId);
      assert.equal(goal.objective, "goal B");
      assert.equal(goal.status, "active");
      assert.doesNotMatch(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);
      assert.equal(harness.sentMessages.length, 1);
      assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
        kind: "continuation",
        goalId: goalB.goalId,
      });
    },
  );
}

nodeTest(
  "delayed session_compact keeps goal active without premature pause or extension follow-up",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    harness.clearSentMessages();

    await emitPersistentAssistantError(harness, 0, "context_length_exceeded");
    t.mock.timers.tick(CONTINUATION_RETRY_MS * 10);
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.sentMessages.length, 0);

    await harness.emit("session_before_compact", sessionBeforeCompactEvent());
    t.mock.timers.tick(CONTINUATION_RETRY_MS * 10);
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.sentMessages.length, 0);

    await harness.emit(
      "session_compact",
      sessionCompactEvent({ reason: "overflow", willRetry: true }),
    );
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.sentMessages.length, 0);
  },
);
