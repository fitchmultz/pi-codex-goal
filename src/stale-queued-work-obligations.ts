import {
  agentEndMessagesIncludeQueuedGoalWork,
  pendingStaleQueuedGoalWorkIdsFromMessages,
} from "./queued-goal-work.ts";
import type {
  AbortingTurnState,
  AgentEndMessage,
  AgentEndObligation,
  TerminalCleanup,
  TerminalObligationPhase,
} from "./stale-queued-work-types.ts";

export function obligationsForStaleAbort(
  staleDeliveryIds: ReadonlySet<string>,
  phase: TerminalObligationPhase,
): AgentEndObligation[] {
  if (staleDeliveryIds.size === 0) {
    return [];
  }
  return [{ deliveryIds: new Set(staleDeliveryIds), acceptsAnonymous: true, phase }];
}

export function setAnonymousMatching(
  obligations: AgentEndObligation[],
  acceptsAnonymous: boolean,
): void {
  for (const obligation of obligations) {
    obligation.acceptsAnonymous = acceptsAnonymous;
  }
}

export function markAllObligationsOlder(cleanup: TerminalCleanup): void {
  for (const obligation of cleanup.pendingAgentEndObligations) {
    obligation.phase = "older";
  }
}

export function consumePendingStaleAgentEnd(
  cleanup: TerminalCleanup,
  messages: AgentEndMessage[],
): boolean {
  const pendingDeliveryIds = pendingDeliveryIdsFromObligations(cleanup.pendingAgentEndObligations);
  const matchedDeliveryIds = pendingStaleQueuedGoalWorkIdsFromMessages(
    messages,
    pendingDeliveryIds,
  );
  const deliveryMatch = consumeDeliveryBearingTerminal(
    cleanup.pendingAgentEndObligations,
    matchedDeliveryIds,
    ["older", "active"],
  );
  if (deliveryMatch.consumed) {
    return true;
  }
  if (!matchesAnonymousStaleAgentEnd(messages)) {
    return false;
  }
  return consumeAnonymousTerminal(cleanup.pendingAgentEndObligations, ["older", "active"]).consumed;
}

export type AbortingAgentEndConsumption = {
  consumedActive: boolean;
  consumedOlder: boolean;
  activePending: boolean;
};

export function consumeAbortingAgentEnd(
  aborting: AbortingTurnState,
  messages: AgentEndMessage[],
): AbortingAgentEndConsumption {
  const { terminalCleanup } = aborting;
  const matchedDeliveryIds = pendingStaleQueuedGoalWorkIdsFromMessages(
    messages,
    allPendingDeliveryIds(terminalCleanup),
  );
  const preferActiveFirst =
    activeTurnEndConsumed(aborting) &&
    matchedDeliveryIds.length > 0 &&
    isSubsetOfSet(matchedDeliveryIds, pendingDeliveryIdsByPhase(terminalCleanup, "active"));

  const deliveryMatch = consumeDeliveryBearingTerminal(
    terminalCleanup.pendingAgentEndObligations,
    matchedDeliveryIds,
    preferActiveFirst ? ["active", "older"] : ["older", "active"],
  );

  let consumedActive = deliveryMatch.consumedActive;
  let consumedOlder = deliveryMatch.consumedOlder;
  if (matchesAnonymousStaleAgentEnd(messages)) {
    const preferActiveAnonymous =
      activeTurnEndConsumed(aborting) &&
      terminalCleanup.pendingAgentEndObligations.some(
        (obligation) => obligation.phase === "active" && obligation.acceptsAnonymous,
      );
    const anonymousMatch = consumeAnonymousTerminal(
      terminalCleanup.pendingAgentEndObligations,
      preferActiveAnonymous ? ["active", "older"] : ["older", "active"],
      { consumeFallbackPhase: true },
    );
    consumedActive ||= anonymousMatch.consumedActive;
    consumedOlder ||= anonymousMatch.consumedOlder;
  }

  return {
    consumedActive,
    consumedOlder,
    activePending: terminalCleanup.pendingAgentEndObligations.some(
      (obligation) => obligation.phase === "active",
    ),
  };
}

function isStaleTerminalAssistantMessage(message: { role: string; stopReason?: string }): boolean {
  return (
    message.role === "assistant" &&
    (message.stopReason === "aborted" ||
      message.stopReason === "stop" ||
      message.stopReason === "error")
  );
}

function matchesAnonymousStaleAgentEnd(messages: AgentEndMessage[]): boolean {
  if (agentEndMessagesIncludeQueuedGoalWork(messages)) {
    return false;
  }
  return messages.some(isStaleTerminalAssistantMessage);
}

function activeTurnEndConsumed(aborting: AbortingTurnState): boolean {
  const { activeTurnIndex, terminalCleanup } = aborting;
  return activeTurnIndex !== null && !terminalCleanup.pendingTurnEndIndexes.has(activeTurnIndex);
}

function allPendingDeliveryIds(cleanup: TerminalCleanup): Set<string> {
  return pendingDeliveryIdsFromObligations(cleanup.pendingAgentEndObligations);
}

function pendingDeliveryIdsByPhase(
  cleanup: TerminalCleanup,
  phase: TerminalObligationPhase,
): Set<string> {
  return pendingDeliveryIdsFromObligations(
    cleanup.pendingAgentEndObligations.filter((obligation) => obligation.phase === phase),
  );
}

function pendingDeliveryIdsFromObligations(
  obligations: readonly AgentEndObligation[],
): Set<string> {
  const deliveryIds = new Set<string>();
  for (const obligation of obligations) {
    for (const deliveryId of obligation.deliveryIds) {
      deliveryIds.add(deliveryId);
    }
  }
  return deliveryIds;
}

function isSubsetOfSet(values: readonly string[], superset: ReadonlySet<string>): boolean {
  for (const value of values) {
    if (!superset.has(value)) {
      return false;
    }
  }
  return true;
}

function obligationMatchesAnyDelivery(
  obligation: AgentEndObligation,
  matchedDeliveryIds: ReadonlySet<string>,
): boolean {
  for (const deliveryId of obligation.deliveryIds) {
    if (matchedDeliveryIds.has(deliveryId)) {
      return true;
    }
  }
  return false;
}

type ConsumptionResult = {
  consumed: boolean;
  consumedOlder: boolean;
  consumedActive: boolean;
};

function emptyConsumptionResult(): ConsumptionResult {
  return { consumed: false, consumedOlder: false, consumedActive: false };
}

function recordConsumedObligation(
  result: ConsumptionResult,
  obligation: AgentEndObligation,
): ConsumptionResult {
  return {
    consumed: true,
    consumedOlder: result.consumedOlder || obligation.phase === "older",
    consumedActive: result.consumedActive || obligation.phase === "active",
  };
}

function consumeObligationAt(
  obligations: AgentEndObligation[],
  index: number,
): AgentEndObligation | null {
  const [obligation] = obligations.splice(index, 1);
  return obligation ?? null;
}

function consumeDeliveryBearingTerminal(
  obligations: AgentEndObligation[],
  matchedDeliveryIds: readonly string[],
  phaseOrder: readonly TerminalObligationPhase[],
): ConsumptionResult {
  let result = emptyConsumptionResult();
  const remainingDeliveryIds = new Set(matchedDeliveryIds);
  for (const phase of phaseOrder) {
    while (remainingDeliveryIds.size > 0) {
      const index = obligations.findIndex(
        (obligation) =>
          obligation.phase === phase &&
          obligationMatchesAnyDelivery(obligation, remainingDeliveryIds),
      );
      if (index < 0) {
        break;
      }
      const consumed = consumeObligationAt(obligations, index);
      if (!consumed) {
        break;
      }
      result = recordConsumedObligation(result, consumed);
      for (const deliveryId of consumed.deliveryIds) {
        remainingDeliveryIds.delete(deliveryId);
      }
    }
  }
  return result;
}

function consumeAnonymousTerminal(
  obligations: AgentEndObligation[],
  phaseOrder: readonly TerminalObligationPhase[],
  options: { consumeFallbackPhase?: boolean } = {},
): ConsumptionResult {
  const result = emptyConsumptionResult();
  const fallbackPhase = options.consumeFallbackPhase === true ? phaseOrder.at(-1) : undefined;

  for (const phase of phaseOrder) {
    for (const [index, obligation] of obligations.entries()) {
      const matchesAnonymous = obligation.acceptsAnonymous || phase === fallbackPhase;
      if (obligation.phase !== phase || !matchesAnonymous) {
        continue;
      }

      const consumed = consumeObligationAt(obligations, index);
      if (consumed) {
        return recordConsumedObligation(result, consumed);
      }
      return result;
    }
  }

  return result;
}
