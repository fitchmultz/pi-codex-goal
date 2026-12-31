import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { createStaleQueuedWorkGuard } from "../src/stale-queued-work-guard.ts";
import { abortStaleTurn, cancelledDelivery } from "./support/stale-queued-work-guard.ts";

const aborted = { role: "assistant", stopReason: "aborted" };
const failed = { role: "assistant", stopReason: "error" };
const stopped = { role: "assistant", stopReason: "stop" };
const skipActive = { skip: true, effects: [{ type: "clearAccounting" }, { type: "refreshUi" }] };

nodeTest(
  "a stale turn_end suppresses accounting without releasing the abort before agent_end",
  () => {
    const guard = createStaleQueuedWorkGuard();
    abortStaleTurn(guard, 0, "stale");

    assert.deepEqual(guard.planTurnEnd(0), skipActive);
    assert.equal(guard.isBlockingContinuation(), true);

    assert.deepEqual(guard.planAgentEnd([cancelledDelivery("stale"), aborted]), skipActive);
    assert.equal(guard.isBlockingContinuation(), false);
  },
);

nodeTest("one cumulative agent_end settles both stale deliveries", () => {
  const guard = createStaleQueuedWorkGuard();
  abortStaleTurn(guard, 0, "older");
  // A provider can return stop after abort, letting Pi drain another follow-up.
  guard.planTurnEnd(0);
  abortStaleTurn(guard, 1, "active");
  guard.planTurnEnd(1);

  assert.deepEqual(
    guard.planAgentEnd([cancelledDelivery("older"), stopped, cancelledDelivery("active"), aborted]),
    skipActive,
  );
  assert.equal(guard.isBlockingContinuation(), false);

  guard.planBeforeAgentStartClearAbort();
  guard.planTurnStart();
  guard.noteRunnableWorkStarted();
  guard.planTurnEnd(0);
  assert.equal(guard.planAgentEnd([failed]).skip, false);
});

nodeTest("an ID-less abort after the active turn_end releases the active abort first", () => {
  const guard = createStaleQueuedWorkGuard();
  abortStaleTurn(guard, 0, "older");
  guard.planTurnEnd(0);
  abortStaleTurn(guard, 1, "active");
  guard.planTurnEnd(1);

  assert.deepEqual(guard.planAgentEnd([aborted]), skipActive);
  assert.equal(guard.isBlockingContinuation(), false);
});
