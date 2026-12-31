import type {
  AgentEndEvent,
  AgentStartEvent,
  ExtensionHandler,
} from "@earendil-works/pi-coding-agent";

import {
  shouldPauseStatusInspectionOnlyContinuation,
  STATUS_INSPECTION_ONLY_CONTINUATION_REASON,
} from "./continuation-scheduler.ts";
import { assistantTurnTokens, isAbortedAssistantMessage } from "./goal-accounting.ts";
import { handleAgentErrorMessage, recordAssistantContextOverflow } from "./recovery-runtime.ts";
import { isErrorAssistantMessage } from "./recovery.ts";
import { runStaleQueuedWorkPlan } from "./stale-queued-work-effects.ts";
import type {
  GoalRuntimeAgentHandlerContext,
  GoalRuntimeEventHandlers,
} from "./goal-runtime-event-handler-types.ts";

export function createAgentEventHandlers(
  deps: GoalRuntimeAgentHandlerContext,
): Pick<GoalRuntimeEventHandlers, "onAgentStart" | "onAgentEnd"> {
  const { runtimeState, stateController, continuation, goalAccounting, resetErrorRecovery } = deps;

  return {
    onAgentStart: (async () => {
      runtimeState.agentRunSequence += 1;
      runtimeState.agentRunFromContinuation = false;
      runtimeState.agentRunToolNames = [];
    }) satisfies ExtensionHandler<AgentStartEvent>,

    onAgentEnd: (async (event, ctx) => {
      if (deps.deliveries.retireQueued()) {
        continuation.noteDroppedGoalStart();
      }
      continuation.clearContinuationState();
      if (
        runStaleQueuedWorkPlan(
          runtimeState.staleQueuedWorkGuard.planAgentEnd(event.messages),
          ctx,
          deps,
        )
      ) {
        continuation.maybeContinueAfterCurrentEvent(ctx);
        return;
      }

      const abortedMessages = event.messages.filter(isAbortedAssistantMessage);
      const abortedTurnTokens = abortedMessages.reduce((sum, message) => {
        return sum + assistantTurnTokens(message);
      }, 0);
      goalAccounting.accountProgress(ctx, false, abortedTurnTokens, true);
      stateController.flushGoalPersistence("runtime");
      if (abortedMessages.length > 0) {
        stateController.pauseForAbort(ctx);
        return;
      }
      const lastError = event.messages.findLast((message) => isErrorAssistantMessage(message));
      if (lastError) {
        handleAgentErrorMessage(lastError, ctx, deps);
        return;
      }

      const lastAssistant = event.messages.findLast((message) => message.role === "assistant");
      if (lastAssistant && recordAssistantContextOverflow(lastAssistant, ctx, deps)) {
        return;
      }
      if (
        shouldPauseStatusInspectionOnlyContinuation(
          runtimeState.agentRunFromContinuation,
          runtimeState.agentRunToolNames,
        )
      ) {
        stateController.pauseForRecovery(ctx, STATUS_INSPECTION_ONLY_CONTINUATION_REASON);
        return;
      }
      resetErrorRecovery();
      continuation.maybeContinue(ctx, true);
    }) satisfies ExtensionHandler<AgentEndEvent>,
  };
}
