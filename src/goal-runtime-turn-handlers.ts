import type {
  ExtensionHandler,
  TurnEndEvent,
  TurnStartEvent,
} from "@earendil-works/pi-coding-agent";

import { shouldPauseStatusInspectionOnlyContinuation } from "./continuation-scheduler.ts";
import {
  assistantTurnTokens,
  isAbortedAssistantMessage,
  isToolUseAssistantMessage,
} from "./goal-accounting.ts";
import { beginAssistantOverflowRecovery } from "./recovery-runtime.ts";
import { isErrorAssistantMessage } from "./recovery.ts";
import { runStaleQueuedWorkPlan } from "./stale-queued-work-effects.ts";
import type {
  GoalRuntimeTurnHandlerContext,
  GoalRuntimeEventHandlers,
  ToolExecutionEndEvent,
} from "./goal-runtime-event-handler-types.ts";

export function createTurnEventHandlers(
  deps: GoalRuntimeTurnHandlerContext,
): Pick<GoalRuntimeEventHandlers, "onTurnStart" | "onToolExecutionEnd" | "onTurnEnd"> {
  const { runtimeState, stateController, goalAccounting, recoveryRuntime, status } = deps;

  return {
    onTurnStart: (async (event, ctx) => {
      runtimeState.currentTurnIndex = event.turnIndex;
      runtimeState.completionGoalId = stateController.getGoal()?.goalId ?? null;
      runStaleQueuedWorkPlan(runtimeState.staleQueuedWorkGuard.planTurnStart(), ctx, deps);
      goalAccounting.beginAccounting();
      status.refreshUi(ctx);
    }) satisfies ExtensionHandler<TurnStartEvent>,

    onToolExecutionEnd: (async (event, ctx) => {
      if (
        runStaleQueuedWorkPlan(runtimeState.staleQueuedWorkGuard.planToolExecutionEnd(), ctx, deps)
      ) {
        return;
      }

      runtimeState.agentRunToolNames.push(event.toolName);
      goalAccounting.accountProgress(ctx, true, 0, true);
      stateController.maybeFlushRuntimePersistence("runtime");
    }) satisfies ExtensionHandler<ToolExecutionEndEvent>,

    onTurnEnd: (async (event, ctx) => {
      if (
        runStaleQueuedWorkPlan(
          runtimeState.staleQueuedWorkGuard.planTurnEnd(event.turnIndex),
          ctx,
          deps,
        )
      ) {
        return;
      }

      const completedTurnTokens = assistantTurnTokens(event.message);
      goalAccounting.accountProgress(ctx, true, completedTurnTokens);
      runtimeState.accounting.turnGoalId = null;
      stateController.flushGoalPersistence("runtime");
      if (isAbortedAssistantMessage(event.message)) {
        stateController.pauseForAbort(ctx);
        return;
      }
      if (isErrorAssistantMessage(event.message)) {
        return;
      }
      if (beginAssistantOverflowRecovery(event.message, ctx, stateController)) {
        return;
      }
      if (event.message.role === "assistant" && event.message.stopReason !== "length") {
        stateController.persistHostOverflowUserReset(false);
      }
      const suppressContinuation = shouldPauseStatusInspectionOnlyContinuation(
        runtimeState.agentRunFromContinuation,
        runtimeState.agentRunToolNames,
      );
      recoveryRuntime.finishSuccessfulAssistantTurn(event.message, ctx, {
        continueGoal: !isToolUseAssistantMessage(event.message) && !suppressContinuation,
      });
    }) satisfies ExtensionHandler<TurnEndEvent>,
  };
}
