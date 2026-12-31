import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { CONTINUATION_RETRY_MS } from "../src/runtime-config.ts";
import {
  assistantMessage,
  createRuntimeHarness,
  deliverQueuedMessage,
  sessionBeforeCompactEvent,
  sessionCompactEvent,
  userBeforeAgentStartEvent,
  type RuntimeHarness,
} from "./support/runtime-harness.ts";

async function startQueuedContinuation(harness: RuntimeHarness): Promise<void> {
  await harness.runCommand("ship it");
  const queued = harness.sentMessages[0];
  assert.ok(queued);
  harness.clearSentMessages();
  await deliverQueuedMessage(harness, queued);
}

nodeTest("timed continuation delivery failure pauses for resume", async (t) => {
  for (const willRetry of [false, true]) {
    await t.test(`willRetry=${willRetry}`, async (st) => {
      st.mock.timers.enable({ apis: ["setTimeout"] });
      const harness = await createRuntimeHarness();
      await startQueuedContinuation(harness);
      const send = harness.sentMessages.push;
      harness.sentMessages.push = () => {
        throw new Error("\x1b[31mdelivery failed\x1b[0m");
      };

      await harness.emit("session_compact", sessionCompactEvent({ willRetry }));
      st.mock.timers.tick(CONTINUATION_RETRY_MS);

      assert.equal(harness.snapshot().goal?.status, "paused");
      assert.match(harness.footerStatuses.at(-1) ?? "", /delivery failed\).*\/goal resume/);

      harness.sentMessages.push = send;
      await harness.runCommand("resume");
      assert.equal(harness.sentMessages.length, 1);
      assert.equal(harness.snapshot().goal?.status, "active");
    });
  }
});

nodeTest("recovery keeps a saved pause when status refresh and notifications throw", async (t) => {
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
    throw new Error("footer unavailable");
  };
  const notices: string[] = [];
  harness.ui.notify = (message) => {
    notices.push(message);
    throw new Error("notifications unavailable");
  };

  t.mock.timers.tick(CONTINUATION_RETRY_MS);
  assert.equal(harness.snapshot().goal?.status, "paused");
  assert.equal(refreshes, 1);
  assert.equal(notices.length, 1);
  assert.match(notices[0] ?? "", /delivery failed.*\/goal resume/);
  assert.doesNotMatch(notices[0] ?? "", /Could not save/);
});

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
  "post-compaction continuation scheduling handles threshold resume and willRetry fallback",
  async (t) => {
    await t.test(
      "threshold compaction without retry queues one continuation even after a late tool turn",
      async (st) => {
        st.mock.timers.enable({ apis: ["setTimeout"] });
        const harness = await createRuntimeHarness();
        await startQueuedContinuation(harness);

        await harness.emit(
          "session_before_compact",
          sessionBeforeCompactEvent({ reason: "threshold" }),
        );
        await harness.emit("session_compact", sessionCompactEvent({ reason: "threshold" }));
        await harness.emit("turn_start", { type: "turn_start", turnIndex: 1, timestamp: 2 });
        await harness.emit("turn_end", {
          type: "turn_end",
          turnIndex: 1,
          message: assistantMessage("toolUse", { input: 10, output: 2 }),
          toolResults: [],
        });

        st.mock.timers.tick(CONTINUATION_RETRY_MS);
        assert.equal(harness.snapshot().goal?.status, "active");
        assert.equal(harness.sentMessages.length, 1);
      },
    );

    await t.test("willRetry compaction polls while busy and falls back once idle", async (st) => {
      st.mock.timers.enable({ apis: ["setTimeout"] });
      const harness = await createRuntimeHarness({ idle: false });
      await startQueuedContinuation(harness);
      const goalId = harness.snapshot().goal?.goalId;
      assert.ok(goalId !== undefined && goalId.length > 0);

      await harness.emit("session_compact", sessionCompactEvent({ willRetry: true }));
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);

      st.mock.timers.tick(CONTINUATION_RETRY_MS);
      assert.equal(harness.sentMessages.length, 0);

      harness.setIdle(true);
      st.mock.timers.tick(CONTINUATION_RETRY_MS);
      assert.equal(harness.sentMessages.length, 1);
      assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
        kind: "continuation",
        goalId,
      });
    });

    await t.test(
      "willRetry compaction fallback survives preflight without an agent start",
      async (st) => {
        st.mock.timers.enable({ apis: ["setTimeout"] });
        const harness = await createRuntimeHarness();
        await startQueuedContinuation(harness);

        await harness.emit("session_compact", sessionCompactEvent({ willRetry: true }));
        await harness.emit(
          "before_agent_start",
          userBeforeAgentStartEvent("preflight that never starts an agent run"),
        );

        st.mock.timers.tick(CONTINUATION_RETRY_MS);
        assert.equal(harness.sentMessages.length, 1);
      },
    );

    await t.test("willRetry compaction fallback cancels when host retry starts", async (st) => {
      st.mock.timers.enable({ apis: ["setTimeout"] });
      const harness = await createRuntimeHarness();
      await startQueuedContinuation(harness);

      await harness.emit(
        "session_before_compact",
        sessionBeforeCompactEvent({ reason: "overflow", willRetry: true }),
      );
      await harness.emit(
        "session_compact",
        sessionCompactEvent({ reason: "overflow", willRetry: true }),
      );
      await harness.emit("agent_start", { type: "agent_start" });

      st.mock.timers.tick(CONTINUATION_RETRY_MS);
      assert.equal(harness.snapshot().goal?.status, "active");
      assert.equal(harness.sentMessages.length, 0);
    });
  },
);
