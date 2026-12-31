import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { createStaleQueuedWorkGuard } from "../src/stale-queued-work-guard.ts";
import { abortStaleTurn, cancelledDelivery } from "./support/stale-queued-work-guard.ts";

const aborted = { role: "assistant", stopReason: "aborted" };
const failed = { role: "assistant", stopReason: "error" };
const skipStale = { skip: true, effects: [{ type: "refreshUi" }] };
const proceed = { skip: false, effects: [] };

nodeTest(
  "user input releases the abort without swallowing a failure before the next context",
  () => {
    const guard = createStaleQueuedWorkGuard();
    abortStaleTurn(guard, 0, "stale");

    assert.deepEqual(guard.planUserInputClearAbort(), {
      skip: false,
      effects: [{ type: "clearAccounting" }, { type: "refreshUi" }],
    });
    assert.equal(guard.isBlockingContinuation(), false);
    assert.deepEqual(guard.planTurnEnd(0), skipStale);
    assert.deepEqual(guard.planAgentEnd([cancelledDelivery("stale"), aborted]), skipStale);

    guard.planBeforeAgentStartClearAbort();
    guard.planTurnStart();
    guard.noteRunnableWorkStarted();
    assert.deepEqual(guard.planTurnEnd(0), proceed);
    assert.deepEqual(guard.planAgentEnd([failed]), proceed);
  },
);

nodeTest("an ID-less failure while the released stale turn is winding down is still stale", () => {
  for (const terminal of [failed, aborted]) {
    const guard = createStaleQueuedWorkGuard();
    abortStaleTurn(guard, 0, "stale");
    guard.planUserInputClearAbort();
    guard.planTurnEnd(0);

    assert.deepEqual(guard.planAgentEnd([terminal]), skipStale, terminal.stopReason);
  }
});

nodeTest(
  "an ID-less failure after accepting a runnable context belongs to the current turn",
  () => {
    const guard = createStaleQueuedWorkGuard();
    abortStaleTurn(guard, 0, "stale");
    guard.planTurnEnd(0);

    guard.planTurnStart();
    guard.noteStaleWorkStarted("another-stale");
    guard.noteRunnableWorkStarted();
    assert.equal(guard.planContextAbort(1), null);

    assert.deepEqual(guard.planTurnEnd(1), proceed);
    assert.deepEqual(guard.planAgentEnd([failed]), proceed);
  },
);

nodeTest(
  "accepting a runnable context still filters identified stale work from the run's terminal",
  () => {
    const guard = createStaleQueuedWorkGuard();
    abortStaleTurn(guard, 0, "stale");
    guard.planTurnEnd(0);

    guard.planTurnStart();
    guard.noteRunnableWorkStarted();
    guard.planContextAbort(1);
    guard.planTurnEnd(1);

    const stopped = { role: "assistant", stopReason: "stop" };
    assert.deepEqual(
      guard.planAgentEnd([cancelledDelivery("stale"), stopped, { role: "user" }, stopped]),
      skipStale,
    );
  },
);
