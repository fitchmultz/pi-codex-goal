import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { createStaleQueuedWorkGuard } from "../src/stale-queued-work-guard.ts";
import { abortStaleTurn } from "./support/stale-queued-work-guard.ts";

nodeTest("a stale-only context aborts without blocking the next turn", () => {
  const guard = createStaleQueuedWorkGuard();
  guard.planTurnStart();
  guard.noteStaleWorkStarted("stale-delivery");

  assert.deepEqual(guard.planContextAbort(0), {
    skip: false,
    effects: [{ type: "clearAccounting" }, { type: "abort" }, { type: "refreshUi" }],
  });
  assert.equal(guard.isBlockingContinuation(), true);

  guard.planTurnEnd(0);
  assert.deepEqual(guard.planTurnStart(), { skip: false, effects: [{ type: "clearAccounting" }] });
  assert.equal(guard.isBlockingContinuation(), false);
});

nodeTest("stale work cannot abort a context that also contains runnable work", () => {
  const guard = createStaleQueuedWorkGuard();
  guard.planTurnStart();
  guard.noteStaleWorkStarted("stale-delivery");
  guard.noteRunnableWorkStarted();
  assert.equal(guard.planContextAbort(0), null);

  guard.planTurnEnd(0);
  abortStaleTurn(guard, 1, "next-stale-delivery");
  assert.equal(guard.isBlockingContinuation(), true);
});

nodeTest("an active stale abort suppresses tool and compaction bookkeeping", () => {
  const guard = createStaleQueuedWorkGuard();
  abortStaleTurn(guard, 0, "stale-delivery");

  const suppressed = {
    skip: true,
    effects: [{ type: "clearAccounting" }, { type: "refreshUi" }],
  };
  assert.deepEqual(guard.planToolExecutionEnd(), suppressed);
  assert.deepEqual(guard.planSessionBeforeCompact(), suppressed);
  assert.deepEqual(guard.planSessionCompact(), suppressed);
});

nodeTest("a new agent start releases stale accounting if the abort did not settle", () => {
  const guard = createStaleQueuedWorkGuard();
  abortStaleTurn(guard, 0, "stale-delivery");
  guard.planTurnEnd(0);

  assert.deepEqual(guard.planBeforeAgentStartClearAbort(), {
    skip: false,
    effects: [{ type: "clearAccounting" }],
  });
  assert.equal(guard.isBlockingContinuation(), false);
});

nodeTest("session shutdown drops stale abort and terminal bookkeeping", () => {
  const guard = createStaleQueuedWorkGuard();
  abortStaleTurn(guard, 0, "stale-delivery");

  assert.deepEqual(guard.planSessionShutdown(), {
    skip: false,
    effects: [{ type: "clearAccounting" }],
  });
  assert.equal(guard.isBlockingContinuation(), false);
  assert.equal(guard.planTurnEnd(0).skip, false);
  assert.equal(guard.planAgentEnd([{ role: "assistant", stopReason: "aborted" }]).skip, false);
});
