import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { formatFooterStatus } from "../src/format.ts";
import { reconstructHostOverflowCapNeedsUserReset } from "../src/state.ts";
import {
  createRuntimeHarness,
  emitPersistentAssistantError,
  emitQueuedTurnThroughContext,
  queuedCustomMessage,
} from "./support/runtime-harness.ts";
import { givenOverflowPausedGoal } from "./support/scenarios.ts";

nodeTest("/goal resume after non-retryable pause resets recovery counters", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  await emitPersistentAssistantError(
    harness,
    0,
    "invalid tool call state: malformed function arguments",
  );
  assert.equal(harness.snapshot().goal?.status, "paused");
  harness.clearSentMessages();

  await harness.runCommand("resume");
  const queued = harness.sentMessages[0];
  assert.ok(queued);
  await emitQueuedTurnThroughContext(harness, [queuedCustomMessage(queued)]);
  await emitPersistentAssistantError(harness, 1, "websocket closed");
  assert.equal(harness.snapshot().goal?.status, "active");
  assert.match(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);
});

for (const errorMessage of ["websocket closed", "context_length_exceeded"] as const) {
  nodeTest(`/goal pause after pending ${errorMessage} clears recovery attention`, async () => {
    const harness = await createRuntimeHarness();
    await harness.runCommand("ship it");
    harness.clearSentMessages();
    harness.footerStatuses.length = 0;

    await emitPersistentAssistantError(harness, 0, errorMessage);
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.match(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);

    await harness.runCommand("pause");
    assert.equal(harness.snapshot().goal?.status, "paused");
    assert.equal(harness.footerStatuses.at(-1), formatFooterStatus(harness.snapshot().goal));
    assert.doesNotMatch(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);
  });
}

nodeTest(
  "persisted overflow user-reset cap cannot be bypassed by resume, replace, clear, or reload",
  async () => {
    const { harness } = await givenOverflowPausedGoal();

    for (const step of [
      async () => {
        await harness.runCommand("resume");
      },
      async () => {
        await harness.runCommand("Direct replacement objective");
      },
      async () => {
        await harness.runCommand("clear");
        await harness.runCommand("Cleared replacement objective");
      },
      async () => {
        await harness.reloadSession();
        await harness.runCommand("resume");
      },
    ]) {
      harness.clearSentMessages();
      await step();
      assert.equal(harness.snapshot().goal?.status, "paused");
      assert.equal(reconstructHostOverflowCapNeedsUserReset(harness.entries), true);
      assert.equal(harness.sentMessages.length, 0);
      assert.match(harness.footerStatuses.at(-1) ?? "", /genuine user message/);
    }

    await harness.emit("message_start", {
      type: "message_start",
      message: {
        role: "user",
        content: [{ type: "text", text: "I reduced the context. Continue." }],
        timestamp: 1,
      },
    });
    assert.equal(reconstructHostOverflowCapNeedsUserReset(harness.entries), false);
    await harness.runCommand("resume");
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.sentMessages.length, 1);
    assert.equal(harness.sentMessages[0]?.message.customType, "pi-codex-goal");
  },
);

nodeTest(
  "overflow before any goal exists starts a newly created goal paused until genuine user input",
  async () => {
    const harness = await createRuntimeHarness();
    await emitPersistentAssistantError(harness, 0, "context_length_exceeded");
    assert.equal(reconstructHostOverflowCapNeedsUserReset(harness.entries), true);

    await harness.runCommand("New objective after overflow");
    assert.equal(harness.snapshot().goal?.status, "paused");
    assert.equal(harness.sentMessages.length, 0);
    assert.match(harness.footerStatuses.at(-1) ?? "", /genuine user message/);

    await harness.emit("message_start", {
      type: "message_start",
      message: {
        role: "user",
        content: [{ type: "text", text: "Context trimmed." }],
        timestamp: 1,
      },
    });
    assert.equal(reconstructHostOverflowCapNeedsUserReset(harness.entries), false);
    await harness.runCommand("resume");
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.sentMessages.length, 1);
  },
);
