import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import type { GoalRuntimeStatus } from "./goal-runtime-status.ts";
import type { StaleQueuedWorkEffect, StaleQueuedWorkPlan } from "./stale-queued-work-types.ts";

export interface StaleQueuedWorkEffectContext {
  status: Pick<GoalRuntimeStatus, "refreshUi">;
  clearActiveAccounting: () => void;
}

export function applyStaleQueuedWorkEffects(
  effects: readonly StaleQueuedWorkEffect[],
  ctx: ExtensionContext,
  context: StaleQueuedWorkEffectContext,
): void {
  for (const effect of effects) {
    switch (effect.type) {
      case "clearAccounting":
        context.clearActiveAccounting();
        break;
      case "refreshUi":
        context.status.refreshUi(ctx);
        break;
      case "abort":
        ctx.abort();
        break;
      default: {
        const _exhaustive: never = effect;
        throw new Error(`Unhandled stale queued-work effect: ${String(_exhaustive)}`);
      }
    }
  }
}

export function runStaleQueuedWorkPlan(
  plan: StaleQueuedWorkPlan,
  ctx: ExtensionContext,
  context: StaleQueuedWorkEffectContext,
): boolean {
  applyStaleQueuedWorkEffects(plan.effects, ctx, context);
  return plan.skip;
}
