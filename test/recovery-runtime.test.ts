import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import type { StatusContext } from "../src/goal-runtime-status.ts";
import { createProviderLimitAutoResumeScheduler } from "../src/provider-limit-auto-resume.ts";
import { createGoalRecoveryMachine } from "../src/recovery-machine.ts";
import { createGoalRecoveryRuntime } from "../src/recovery-runtime.ts";
import { CONTINUATION_RETRY_MS, PROVIDER_LIMIT_AUTO_RESUME_MS } from "../src/runtime-config.ts";
import type { ThreadGoal } from "../src/types.ts";
import { createRuntimeHarness } from "./support/runtime-harness.ts";
import { testUi } from "./support/sdk-fixture.ts";

const activeGoal: ThreadGoal = {
  goalId: "goal-a",
  objective: "ship it",
  status: "active",
  tokenBudget: null,
  usage: { tokensUsed: 0, activeSeconds: 0 },
  createdAt: 0,
  updatedAt: 0,
};

function createRecoveryTestRuntime(initialGoal: ThreadGoal | null = activeGoal) {
  let goal = initialGoal;
  const recoveryState = createGoalRecoveryMachine();
  let clearContinuationCount = 0;
  let continueCount = 0;
  let refreshCount = 0;
  const pauses: string[] = [];
  const autoResumes: string[] = [];

  const ctx = {
    mode: "print",
    ui: testUi(),
  } satisfies StatusContext;

  const runtime = createGoalRecoveryRuntime<StatusContext>({
    getGoal: () => goal,
    getRecoveryState: () => recoveryState,
    clearContinuationState: () => {
      clearContinuationCount += 1;
    },
    pauseGoalForRecovery: (_ctx, reason) => {
      pauses.push(reason);
      if (goal) {
        goal = { ...goal, status: "paused" };
      }
      recoveryState.setRecoveryPausedAttention(reason);
    },
    refreshUi: () => {
      refreshCount += 1;
    },
    maybeContinue: () => {
      continueCount += 1;
    },
    scheduleProviderLimitAutoResume: (goalId) => {
      autoResumes.push(goalId);
    },
  });

  return {
    ctx,
    runtime,
    pauses,
    autoResumes,
    setGoal: (next: ThreadGoal | null) => {
      goal = next;
    },
    get clearContinuationCount() {
      return clearContinuationCount;
    },
    get continueCount() {
      return continueCount;
    },
    get refreshCount() {
      return refreshCount;
    },
    get recoveryState() {
      return recoveryState;
    },
  };
}

nodeTest(
  "pending transient error clears continuation and refreshes UI, while inactive goals are ignored",
  () => {
    const active = createRecoveryTestRuntime();
    active.runtime.handlePersistentAssistantError(
      { role: "assistant", stopReason: "error", errorMessage: "websocket closed" },
      active.ctx,
    );
    assert.equal(active.clearContinuationCount, 1);
    assert.equal(active.refreshCount, 1);
    assert.equal(active.continueCount, 0);
    assert.deepEqual(active.recoveryState.attention, {
      kind: "pending",
      reason: "provider error (websocket closed)",
    });

    const paused = createRecoveryTestRuntime({ ...activeGoal, status: "paused" });
    paused.runtime.handlePersistentAssistantError(
      { role: "assistant", stopReason: "error", errorMessage: "websocket closed" },
      paused.ctx,
    );
    paused.runtime.handleSilentContextOverflow(paused.ctx);
    assert.equal(paused.clearContinuationCount, 0);
    assert.equal(paused.refreshCount, 0);
    assert.equal(paused.pauses.length, 0);
    assert.equal(paused.recoveryState.attention, null);
  },
);

nodeTest(
  "recovery pause delegates without duplicating continuation clear or UI refresh and schedules auto-resume only for provider limits",
  () => {
    const overflow = createRecoveryTestRuntime();
    overflow.runtime.handlePersistentAssistantError(
      { role: "assistant", stopReason: "error", errorMessage: "context_length_exceeded" },
      overflow.ctx,
    );
    overflow.runtime.onSessionCompact();
    overflow.runtime.handlePersistentAssistantError(
      { role: "assistant", stopReason: "error", errorMessage: "context_length_exceeded" },
      overflow.ctx,
    );
    assert.equal(overflow.clearContinuationCount, 0);
    assert.equal(overflow.refreshCount, 0);
    assert.match(overflow.pauses.at(-1) ?? "", /context window recovery failed/);
    assert.deepEqual(overflow.autoResumes, []);

    const nonLimit = createRecoveryTestRuntime();
    nonLimit.runtime.handlePersistentAssistantError(
      { role: "assistant", stopReason: "error", errorMessage: "invalid api key" },
      nonLimit.ctx,
    );
    assert.equal(nonLimit.pauses.length, 1);
    assert.deepEqual(nonLimit.autoResumes, []);

    const providerLimit = createRecoveryTestRuntime();
    providerLimit.runtime.handlePersistentAssistantError(
      { role: "assistant", stopReason: "error", errorMessage: "insufficient_quota 429" },
      providerLimit.ctx,
    );
    assert.equal(providerLimit.clearContinuationCount, 0);
    assert.equal(providerLimit.refreshCount, 0);
    assert.deepEqual(providerLimit.autoResumes, [activeGoal.goalId]);
  },
);

nodeTest(
  "finishSuccessfulAssistantTurn resets counters and continues only when continueGoal is enabled",
  () => {
    const harness = createRecoveryTestRuntime();

    harness.runtime.handlePersistentAssistantError(
      { role: "assistant", stopReason: "error", errorMessage: "context_length_exceeded" },
      harness.ctx,
    );
    harness.runtime.finishSuccessfulAssistantTurn(
      { role: "assistant", stopReason: "toolUse" },
      harness.ctx,
      { continueGoal: false },
    );
    assert.equal(harness.continueCount, 0);
    assert.equal(harness.refreshCount, 1);
    assert.equal(harness.recoveryState.counters.compactionAttempts, 0);
    assert.equal(harness.recoveryState.counters.signature, null);

    harness.runtime.handlePersistentAssistantError(
      { role: "assistant", stopReason: "error", errorMessage: "websocket closed" },
      harness.ctx,
    );
    harness.runtime.finishSuccessfulAssistantTurn(
      { role: "assistant", stopReason: "stop" },
      harness.ctx,
    );
    assert.equal(harness.continueCount, 1);
    assert.equal(harness.recoveryState.counters.transientAttempts, 0);

    harness.runtime.finishSuccessfulAssistantTurn(
      { role: "assistant", stopReason: "aborted" },
      harness.ctx,
    );
    assert.equal(harness.continueCount, 1);
  },
);

nodeTest(
  "provider-limit auto-resume retries while busy and invalidates cleared or superseded timers",
  async (t) => {
    const harness = await createRuntimeHarness({ idle: false, pendingMessages: true });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const resumed: string[] = [];

    const scheduler = createProviderLimitAutoResumeScheduler({
      scheduleTimer: (_ctx, delayMs, callback) => setTimeout(callback, delayMs),
      resume: (goalId) => {
        resumed.push(goalId);
      },
    });
    t.after(scheduler.clear);

    scheduler.schedule("goal-1", harness.context);
    assert.equal(scheduler.isScheduledFor("goal-1"), true);

    t.mock.timers.tick(PROVIDER_LIMIT_AUTO_RESUME_MS);
    assert.deepEqual(resumed, []);
    assert.equal(scheduler.isScheduledFor("goal-1"), true);

    harness.setIdle(true);
    harness.setPendingMessages(false);
    t.mock.timers.tick(CONTINUATION_RETRY_MS);
    assert.deepEqual(resumed, ["goal-1"]);
    assert.equal(scheduler.isScheduledFor("goal-1"), false);

    // Rescheduling or clearing invalidates prior timer generations.
    scheduler.schedule("goal-old", harness.context);
    scheduler.schedule("goal-new", harness.context);
    assert.equal(scheduler.isScheduledFor("goal-old"), false);
    assert.equal(scheduler.isScheduledFor("goal-new"), true);
    scheduler.clear();
    assert.equal(scheduler.isScheduledFor("goal-new"), false);

    t.mock.timers.tick(PROVIDER_LIMIT_AUTO_RESUME_MS + CONTINUATION_RETRY_MS);
    assert.deepEqual(resumed, ["goal-1"]);
  },
);
