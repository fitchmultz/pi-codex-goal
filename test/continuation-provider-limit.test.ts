import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { CONTINUATION_RETRY_MS, PROVIDER_LIMIT_AUTO_RESUME_MS } from "../src/runtime-config.ts";
import {
  createRuntimeHarness,
  deliverQueuedMessage,
  emitPersistentAssistantError,
  sessionShutdownEvent,
} from "./support/runtime-harness.ts";

async function activeGoal() {
  const harness = await createRuntimeHarness();
  await harness.runTool("create_goal", { objective: "ship it" });
  return harness;
}

nodeTest("auto-resume journal failure leaves the goal paused and manually resumable", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = await activeGoal();
  await emitPersistentAssistantError(harness, 0, "usage limit has been reached");
  const append = harness.entries.push;
  harness.entries.push = () => {
    throw new Error("journal append failed");
  };
  try {
    t.mock.timers.tick(PROVIDER_LIMIT_AUTO_RESUME_MS);
  } finally {
    harness.entries.push = append;
  }

  assert.match(harness.footerStatuses.at(-1) ?? "", /journal append failed.*\/goal resume/);
  assert.equal(harness.snapshot().goal?.status, "paused");
  t.mock.timers.tick(PROVIDER_LIMIT_AUTO_RESUME_MS);
  assert.equal(harness.sentMessages.length, 0);

  await harness.runCommand("resume");
  assert.equal(harness.sentMessages.length, 1);
  assert.equal(harness.snapshot().goal?.status, "active");
});

nodeTest("provider-limit pauses retry after the advertised delay", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = await activeGoal();
  await emitPersistentAssistantError(harness, 0, "usage limit has been reached");
  const paused = harness.snapshot().goal;
  assert.equal(paused?.status, "paused");
  assert.match(harness.footerStatuses.at(-1) ?? "", /Auto-resume will retry in about 5 minutes/);

  t.mock.timers.tick(PROVIDER_LIMIT_AUTO_RESUME_MS - 1);
  assert.equal(harness.sentMessages.length, 0);
  t.mock.timers.tick(1);

  assert.partialDeepStrictEqual(harness.snapshot().goal, {
    goalId: paused.goalId,
    status: "active",
  });
  assert.equal(harness.sentMessages.length, 1);
  const content = harness.sentMessages[0]?.message.content;
  assert.ok(typeof content === "string");
  assert.match(content, /<untrusted_objective>/);
});

const workRejection =
  "The requested model is not available in this workspace. ChatGPT rotation: openai-codex does not have access to the requested model";
const rotationUnavailable = "No usable ChatGPT subscription account for gpt-6-luna.";

for (const [name, error, resumes] of [
  [
    "shared provider refusal",
    `${rotationUnavailable} ChatGPT rotation: openai reported a usage limit earlier and is not tried for ~1 min.`,
    true,
  ],
  [
    "shared CodexBar depletion alongside a Work rejection",
    `${workRejection}; openai is depleted per CodexBar for up to ~1 min.`,
    true,
  ],
  [
    "sign-in guidance alone",
    `${rotationUnavailable} Check native model support and /login openai; /sub-rotate retry retries blocked accounts.`,
    false,
  ],
  [
    "Work model rejection alone",
    `${workRejection}. Select a model your Work account can access.`,
    false,
  ],
  ["non-limit provider error", "invalid api key", false],
] as const) {
  nodeTest(`provider-limit auto-resume eligibility: ${name}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const harness = await activeGoal();
    await emitPersistentAssistantError(harness, 0, error);
    assert.equal(harness.snapshot().goal?.status, "paused");
    if (!resumes) {
      assert.doesNotMatch(harness.footerStatuses.at(-1) ?? "", /Auto-resume/);
    }

    t.mock.timers.tick(PROVIDER_LIMIT_AUTO_RESUME_MS);
    assert.equal(harness.snapshot().goal?.status, resumes ? "active" : "paused");
    assert.equal(harness.sentMessages.length, resumes ? 1 : 0);
  });
}

nodeTest("provider-limit auto-resume waits for the host and its queue to be idle", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = await activeGoal();
  await emitPersistentAssistantError(harness, 0, "usage limit has been reached");

  harness.setIdle(false);
  t.mock.timers.tick(PROVIDER_LIMIT_AUTO_RESUME_MS);
  assert.equal(harness.snapshot().goal?.status, "paused");
  assert.equal(harness.sentMessages.length, 0);

  harness.setIdle(true);
  harness.setPendingMessages(true);
  t.mock.timers.tick(CONTINUATION_RETRY_MS);
  assert.equal(harness.sentMessages.length, 0);

  harness.setPendingMessages(false);
  t.mock.timers.tick(CONTINUATION_RETRY_MS);
  assert.equal(harness.snapshot().goal?.status, "active");
  assert.equal(harness.sentMessages.length, 1);
});

nodeTest("manual resume prevents a second provider-limit follow-up", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = await activeGoal();
  await emitPersistentAssistantError(harness, 0, "insufficient_quota 429");

  await harness.runCommand("resume");
  assert.equal(harness.snapshot().goal?.status, "active");
  assert.equal(harness.sentMessages.length, 1);
  t.mock.timers.tick(PROVIDER_LIMIT_AUTO_RESUME_MS);
  assert.equal(harness.sentMessages.length, 1);
});

for (const action of ["cancel", "user input", "shutdown"] as const) {
  nodeTest(`${action} cancels provider-limit auto-resume`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const harness = await activeGoal();
    await emitPersistentAssistantError(harness, 0, "usage limit has been reached");
    assert.match(harness.footerStatuses.at(-1) ?? "", /Auto-resume will retry/);

    switch (action) {
      case "cancel":
        await harness.runCommand("resume cancel");
        assert.match(harness.footerStatuses.at(-1) ?? "", /Goal needs attention.*\/goal resume/);
        assert.doesNotMatch(harness.footerStatuses.at(-1) ?? "", /Auto-resume/);
        break;
      case "user input":
        await harness.emit("input", {
          type: "input",
          text: "I'll handle it",
          source: "user",
          streamingBehavior: "normal",
        });
        break;
      case "shutdown":
        await harness.emit("session_shutdown", sessionShutdownEvent());
        break;
    }

    t.mock.timers.tick(PROVIDER_LIMIT_AUTO_RESUME_MS);
    assert.equal(harness.snapshot().goal?.status, "paused");
    assert.equal(harness.sentMessages.length, 0);
  });
}

nodeTest("each provider-limit failure after auto-resume gets one retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = await activeGoal();

  for (const turnIndex of [0, 1]) {
    await emitPersistentAssistantError(harness, turnIndex, "FreeUsageLimitError");
    assert.equal(harness.snapshot().goal?.status, "paused");
    assert.equal(harness.sentMessages.length, 0);

    t.mock.timers.tick(PROVIDER_LIMIT_AUTO_RESUME_MS);
    assert.equal(harness.snapshot().goal?.status, "active");
    assert.equal(harness.sentMessages.length, 1);
    const [resumed] = harness.sentMessages;
    assert.ok(resumed);
    await deliverQueuedMessage(harness, resumed);
    harness.clearSentMessages();
  }
});
