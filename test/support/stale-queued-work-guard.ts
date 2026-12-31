import type { StaleQueuedWorkGuard } from "../../src/stale-queued-work-guard.ts";
import type { AgentEndMessage } from "../../src/stale-queued-work-types.ts";
import { CUSTOM_ENTRY_TYPE } from "../../src/types.ts";

export function abortStaleTurn(
  guard: StaleQueuedWorkGuard,
  turnIndex: number,
  deliveryId: string,
): void {
  guard.planTurnStart();
  guard.noteStaleWorkStarted(deliveryId);
  guard.planContextAbort(turnIndex);
}

export function cancelledDelivery(deliveryId: string): AgentEndMessage {
  return {
    role: "custom",
    customType: CUSTOM_ENTRY_TYPE,
    details: {
      kind: "stale_continuation",
      lifecycle: "cancelled",
      goalId: "goal-1",
      generation: "activation-1",
      deliveryId,
    },
  };
}
