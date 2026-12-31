import assert from "node:assert/strict";
import { mock, test as nodeTest } from "node:test";
import { CONTINUATION_RETRY_MS } from "../src/runtime-config.ts";

import {
  createRuntimeHarness,
  deliverQueuedMessage,
  userBeforeAgentStartEvent,
  flushContinuationScheduler,
  sessionCompactEvent,
  type RuntimeHarness,
} from "./support/runtime-harness.ts";

async function startQueuedContinuation(harness: RuntimeHarness): Promise<void> {
  await harness.runCommand("ship it");
  const queued = harness.sentMessages[0];
  assert.ok(queued);
  harness.clearSentMessages();

  await deliverQueuedMessage(harness, queued);
}

for (const willRetry of [false, true]) {
  nodeTest(
    `timed continuation delivery failure pauses for resume (willRetry=${willRetry})`,
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const harness = await createRuntimeHarness();
      await startQueuedContinuation(harness);
      const send = harness.sentMessages.push;
      harness.sentMessages.push = () => {
        throw new Error("\x1b[31mdelivery failed\x1b[0m");
      };
      await harness.emit("session_compact", sessionCompactEvent({ willRetry }));
      t.mock.timers.tick(CONTINUATION_RETRY_MS);
      assert.equal(harness.snapshot().goal?.status, "paused");
      assert.match(harness.footerStatuses.at(-1) ?? "", /delivery failed\).*\/goal resume/);
      harness.sentMessages.push = send;
      await harness.runCommand("resume");
      assert.equal(harness.sentMessages.length, 1);
      assert.equal(harness.snapshot().goal?.status, "active");
    },
  );
}

for (const persistent of [false, true]) {
  nodeTest(
    `recovery keeps a saved pause when setStatus throws (persistent=${persistent})`,
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const harness = await createRuntimeHarness();
      await startQueuedContinuation(harness);
      await harness.emit("session_compact", sessionCompactEvent());
      harness.sentMessages.push = () => {
        throw new Error("delivery failed");
      };
      let refreshes = 0;
      harness.ui.setStatus = () => {
        refreshes += 1;
        if (persistent || refreshes === 1) {
          throw new Error("footer unavailable");
        }
      };
      const notices: string[] = [];
      harness.ui.notify = (message) => {
        notices.push(message);
        if (persistent) {
          throw new Error("notifications unavailable");
        }
      };
      t.mock.timers.tick(CONTINUATION_RETRY_MS);
      assert.equal(harness.snapshot().goal?.status, "paused");
      assert.equal(refreshes, 1);
      assert.equal(notices.length, 1);
      assert.match(notices[0] ?? "", /delivery failed.*\/goal resume/);
      assert.doesNotMatch(notices[0] ?? "", /Could not save/);
    },
  );
}

nodeTest(
  "a failed recovery write reports the journal error and preserves the in-memory pause",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const harness = await createRuntimeHarness();
    await startQueuedContinuation(harness);
    await harness.emit("session_compact", sessionCompactEvent());
    const notices: string[] = [];
    harness.ui.notify = (message) => {
      notices.push(message);
    };
    harness.sentMessages.push = () => {
      throw new Error("delivery failed");
    };
    const append = harness.entries.push;
    harness.entries.push = () => {
      throw new Error("\x1b[31mdisk full\x1b[0m");
    };
    try {
      t.mock.timers.tick(CONTINUATION_RETRY_MS);
    } finally {
      harness.entries.push = append;
    }
    assert.deepEqual(notices, ["Could not save the paused goal: disk full"]);
    assert.match(harness.footerStatuses.at(-1) ?? "", /delivery failed.*\/goal resume/);
    await harness.runCommand("");
    assert.match(notices.at(-1) ?? "", /Status: paused/);
    assert.equal(harness.snapshot().goal?.status, "active");
    await harness.shutdown("quit");
    assert.equal(harness.snapshot().goal?.status, "paused");
  },
);

nodeTest(
  "willRetry session compaction falls back after grace when host retry never starts",
  async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const harness = await createRuntimeHarness();
      await startQueuedContinuation(harness);

      await harness.emit("session_compact", sessionCompactEvent({ willRetry: true }));

      const goal = harness.snapshot().goal;
      assert.equal(goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);

      flushContinuationScheduler();
      assert.equal(harness.sentMessages.length, 1);
      assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
        kind: "continuation",
        goalId: goal.goalId,
      });
    } finally {
      mock.timers.reset();
    }
  },
);

nodeTest("willRetry session compaction fallback keeps polling while session is busy", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const harness = await createRuntimeHarness({ idle: false });
    await startQueuedContinuation(harness);

    await harness.emit("session_compact", sessionCompactEvent({ willRetry: true }));

    flushContinuationScheduler();
    assert.equal(harness.sentMessages.length, 0);

    harness.setIdle(true);
    flushContinuationScheduler();
    assert.equal(harness.sentMessages.length, 1);
  } finally {
    mock.timers.reset();
  }
});

nodeTest(
  "willRetry session compaction fallback survives preflight without an agent start",
  async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const harness = await createRuntimeHarness();
      await startQueuedContinuation(harness);

      await harness.emit("session_compact", sessionCompactEvent({ willRetry: true }));
      await harness.emit(
        "before_agent_start",
        userBeforeAgentStartEvent("preflight that never starts an agent run"),
      );

      flushContinuationScheduler();
      assert.equal(harness.sentMessages.length, 1);
    } finally {
      mock.timers.reset();
    }
  },
);

nodeTest("willRetry session compaction fallback is cancelled when host retry starts", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const harness = await createRuntimeHarness();
    await startQueuedContinuation(harness);

    await harness.emit("session_compact", sessionCompactEvent({ willRetry: true }));
    await harness.emit("agent_start", { type: "agent_start" });

    flushContinuationScheduler();
    assert.equal(harness.sentMessages.length, 0);
  } finally {
    mock.timers.reset();
  }
});
