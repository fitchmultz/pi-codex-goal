import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test as nodeTest } from "node:test";

import type { StatusContext } from "../src/goal-runtime-status.ts";
import type { ThreadGoal } from "../src/types.ts";

const REAL_OVERFLOW_SUFFIX = "?pi-codex-goal-real";
const PI_AI_OVERFLOW_PATH = "/@earendil-works/pi-ai/dist/utils/overflow.js";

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
  "handleAgentErrorMessage invokes persistent error recovery once when an error turn overflows by token count",
  async () => {
    // Simulate a host pi-ai build whose isContextOverflow(message, contextWindow)
    // flags token-count overflow on stopReason "error" even when errorMessage does
    // not match text-based overflow patterns.
    const hooks = registerHooks({
      load(url, context, nextLoad) {
        if (url.endsWith(REAL_OVERFLOW_SUFFIX)) {
          return nextLoad(url.slice(0, -REAL_OVERFLOW_SUFFIX.length), context);
        }
        if (url.endsWith(PI_AI_OVERFLOW_PATH)) {
          const realUrl = `${url}${REAL_OVERFLOW_SUFFIX}`;
          return {
            format: "module",
            shortCircuit: true,
            source: [
              `export * from ${JSON.stringify(realUrl)};`,
              `import { isContextOverflow as realIsContextOverflow } from ${JSON.stringify(realUrl)};`,
              "export function isContextOverflow(message, contextWindow) {",
              "  if (",
              "    contextWindow !== undefined &&",
              "    contextWindow > 0 &&",
              "    message.usage.input + message.usage.cacheRead > contextWindow",
              "  ) {",
              "    return true;",
              "  }",
              "  return realIsContextOverflow(message, contextWindow);",
              "}",
            ].join("\n"),
          };
        }
        return nextLoad(url, context);
      },
    });

    try {
      const [
        { handleAgentErrorMessage },
        { createGoalRecoveryMachine },
        { createGoalRecoveryRuntime },
        { isAssistantContextOverflow, isContextOverflowError },
        { createRuntimeHarness },
      ] = await Promise.all([
        import("../src/goal-runtime-event-utils.ts"),
        import("../src/recovery-machine.ts"),
        import("../src/recovery-runtime.ts"),
        import("../src/recovery.ts"),
        import("./support/runtime-harness.ts"),
      ]);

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

      assert.equal(isAssistantContextOverflow(message, 128_000), true);
      assert.equal(isContextOverflowError(message.errorMessage, undefined), false);

      handleAgentErrorMessage(message, harness.context, {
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
      });

      assert.equal(beginOverflowCalls, 1);
      assert.equal(silentOverflowCalls, 0);
      assert.equal(persistentErrorCalls, 1);
      assert.equal(recoveryState.counters.transientAttempts, 1);
      assert.deepEqual(recoveryState.attention, {
        kind: "pending",
        reason: "provider error (websocket closed)",
      });
    } finally {
      hooks.deregister();
    }
  },
);
