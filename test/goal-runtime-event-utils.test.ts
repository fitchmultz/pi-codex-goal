import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { handleAgentErrorMessage } from "../src/goal-runtime-event-utils.ts";
import type { StatusContext } from "../src/goal-runtime-status.ts";
import { createGoalRecoveryMachine } from "../src/recovery-machine.ts";
import { createGoalRecoveryRuntime } from "../src/recovery-runtime.ts";
import { isContextOverflowError } from "../src/recovery.ts";
import type { ThreadGoal } from "../src/types.ts";
import { createRuntimeHarness } from "./support/runtime-harness.ts";

const activeGoal: ThreadGoal = {
  goalId: "goal-a",
  objective: "ship it",
  status: "active",
  tokenBudget: null,
  usage: { tokensUsed: 0, activeSeconds: 0 },
  createdAt: 0,
  updatedAt: 0,
};

nodeTest(
  "handleAgentErrorMessage invokes persistent error recovery once when an error turn overflows with non-overflow error text",
  async () => {
    const harness = await createRuntimeHarness({ contextWindow: 128_000 });
    const recoveryState = createGoalRecoveryMachine();
    const recoveryRuntime = createGoalRecoveryRuntime<StatusContext>({
      getGoal: () => activeGoal,
      getRecoveryState: () => recoveryState,
      clearContinuationState: () => {
        /* No queued continuation in this test. */
      },
      pauseGoalForRecovery: (_ctx, reason) => {
        recoveryState.setRecoveryPausedAttention(reason);
      },
      refreshUi: () => {
        /* UI updates are not asserted in this test. */
      },
      maybeContinue: () => {
        /* Continuation is not scheduled in this test. */
      },
      scheduleProviderLimitAutoResume: () => {
        /* No provider-limit timer in this test. */
      },
    });

    let beginOverflowCalls = 0;
    let persistentErrorCalls = 0;
    let silentOverflowCalls = 0;
    const message = {
      role: "assistant",
      stopReason: "error",
      errorMessage: "websocket closed",
      usage: { input: 130_000, output: 0, cacheRead: 0 },
    };

    assert.equal(isContextOverflowError(message.errorMessage, undefined), false);

    handleAgentErrorMessage(
      message,
      harness.context,
      {
        stateController: {
          beginOverflowRecovery: (_ctx, needsUserReset = true) => {
            beginOverflowCalls += 1;
            recoveryState.beginHostOverflowRecovery(needsUserReset);
          },
        },
        recoveryRuntime: {
          handlePersistentAssistantError: (errorMessage, ctx) => {
            persistentErrorCalls += 1;
            recoveryRuntime.handlePersistentAssistantError(errorMessage, ctx);
          },
          handleSilentContextOverflow: (ctx) => {
            silentOverflowCalls += 1;
            recoveryRuntime.handleSilentContextOverflow(ctx);
          },
        },
      },
      true,
    );

    assert.equal(beginOverflowCalls, 1);
    assert.equal(silentOverflowCalls, 0);
    assert.equal(persistentErrorCalls, 1);
    assert.equal(recoveryState.counters.transientAttempts, 1);
    assert.deepEqual(recoveryState.attention, {
      kind: "pending",
      reason: "provider error (websocket closed)",
    });
  },
);
