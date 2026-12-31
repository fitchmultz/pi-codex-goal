import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";

import { continuationPrompt } from "./prompts.ts";
import { goalDeliveryDetails, type GoalDeliveries } from "./goal-delivery.ts";
import { reconstructGoal } from "./state.ts";
import {
  recoveryPhaseBlocksContinuation,
  type GoalRecoveryMachineState,
} from "./recovery-machine.ts";
import { isRecoveryPendingAttention } from "./recovery.ts";
import { CONTINUATION_RETRY_MS } from "./runtime-config.ts";
import type { StaleQueuedWorkGuard } from "./stale-queued-work-guard.ts";
import type { ThreadGoal } from "./types.ts";

export type ScheduleGoalTimer = (
  ctx: ExtensionContext,
  delayMs: number,
  run: () => void,
) => ReturnType<typeof setTimeout>;

export const STATUS_INSPECTION_ONLY_CONTINUATION_REASON =
  "continuation only re-inspected goal status with no actionable progress";

/** A hidden continuation that only inspects goal status has made no progress. */
export function shouldPauseStatusInspectionOnlyContinuation(
  fromContinuation: boolean,
  toolNames: readonly string[],
): boolean {
  return (
    fromContinuation &&
    toolNames.length > 0 &&
    toolNames.every((name) => name === "get_goal" || name.endsWith("__get_goal"))
  );
}

interface ContinuationSchedulerDeps {
  scheduleTimer: ScheduleGoalTimer;
  deliveries: Pick<GoalDeliveries, "send">;
  getGoal: () => ThreadGoal | null;
  getRecoveryState: () => GoalRecoveryMachineState;
  staleQueuedWorkGuard: StaleQueuedWorkGuard;
  getCurrentTurnIndex: () => number | null;
  getAgentRunSequence: () => number;
}

interface PostCompactContinuationOptions {
  turnIndex: number | null;
  agentRunSequence: number;
  prepareContinuation?: () => boolean;
}

function hasDeliveredObjectiveRefresh(entry: SessionEntry, goalId: string): boolean {
  if (entry.type !== "custom_message") {
    return false;
  }
  const details = goalDeliveryDetails({
    role: "custom",
    customType: entry.customType,
    details: entry.details,
  });
  return (
    details?.kind === "continuation" &&
    details.lifecycle === "delivered" &&
    details.goalId === goalId &&
    details.objectiveRefresh === true
  );
}

type RefreshJournal = {
  getBranch: (fromId?: string, options?: { images: "defer" }) => readonly SessionEntry[];
};

function needsCompactionRefresh(journal: RefreshJournal, goalId: string): boolean {
  // Fitch Pi can defer archived media on this metadata scan. Official Pi ignores the extra argument.
  const branch = journal.getBranch(undefined, { images: "defer" });
  const index = branch.findLastIndex(
    (entry) => entry.type === "compaction" || hasDeliveredObjectiveRefresh(entry, goalId),
  );
  return (
    branch[index]?.type === "compaction" &&
    reconstructGoal(branch.slice(0, index)).goal?.goalId === goalId
  );
}

export function createContinuationScheduler(
  deps: ContinuationSchedulerDeps,
): ContinuationScheduler {
  return new ContinuationScheduler(deps);
}

class ContinuationScheduler {
  private readonly deps: ContinuationSchedulerDeps;

  constructor(deps: ContinuationSchedulerDeps) {
    this.deps = deps;
  }

  private continuationQueuedFor: string | null = null;
  private droppedGoalStartId: string | null = null;
  private continuationScheduledFor: string | null = null;
  private continuationScheduledDelayMs: number | null = null;
  private continuationTimer: ReturnType<typeof setTimeout> | null = null;
  private postCompactContinuationTimer: ReturnType<typeof setTimeout> | null = null;

  clearContinuationTimer = (): void => {
    if (this.continuationTimer) {
      clearTimeout(this.continuationTimer);
      this.continuationTimer = null;
    }
    this.continuationScheduledFor = null;
    this.continuationScheduledDelayMs = null;
  };

  clearPostCompactContinuationFallback = (): void => {
    if (!this.postCompactContinuationTimer) {
      return;
    }
    clearTimeout(this.postCompactContinuationTimer);
    this.postCompactContinuationTimer = null;
  };

  clearContinuationState = (): void => {
    this.clearContinuationTimer();
    this.continuationQueuedFor = null;
  };

  clearContinuationStateFor = (goalId: string): void => {
    if (this.continuationQueuedFor === goalId) {
      this.continuationQueuedFor = null;
    }
    if (this.continuationScheduledFor === goalId) {
      this.clearContinuationTimer();
    }
  };

  markContinuationQueued = (goalId: string): void => {
    this.continuationQueuedFor = goalId;
  };

  noteDroppedGoalStart = (): void => {
    this.droppedGoalStartId = this.deps.getGoal()?.goalId ?? null;
  };

  clearDroppedGoalStart = (): void => {
    this.droppedGoalStartId = null;
  };

  // Decide at delivery from committed entries, not lifecycle events or boundary drafts:
  // compaction may commit while a continuation is already queued.
  fullPromptForDelivery = (goalId: string, journal: RefreshJournal): string | null => {
    const goal = this.deps.getGoal();
    if (
      !goal ||
      goal.goalId !== goalId ||
      goal.status !== "active" ||
      (this.droppedGoalStartId !== goalId && !needsCompactionRefresh(journal, goalId))
    ) {
      return null;
    }
    this.clearDroppedGoalStart();
    return continuationPrompt(goal);
  };

  hasPendingRecoveryAttention = (): boolean => {
    const goal = this.deps.getGoal();
    return (
      goal?.status === "active" &&
      isRecoveryPendingAttention(this.deps.getRecoveryState().attention)
    );
  };

  sendContinuation = (goalToContinue: ThreadGoal): void => {
    this.continuationQueuedFor = goalToContinue.goalId;
    this.deps.deliveries.send(goalToContinue, "continuation");
  };

  canPlanContinuationFor = (goal: ThreadGoal | null): goal is ThreadGoal => {
    return Boolean(
      !this.deps.staleQueuedWorkGuard.isBlockingContinuation() &&
      goal &&
      goal.status === "active" &&
      this.continuationQueuedFor !== goal.goalId &&
      !this.hasPendingRecoveryAttention() &&
      !recoveryPhaseBlocksContinuation(this.deps.getRecoveryState().phase),
    );
  };

  scheduleContinuationCheck = (goalId: string, ctx: ExtensionContext, delayMs: number): void => {
    if (this.continuationTimer && this.continuationScheduledFor === goalId) {
      if (
        this.continuationScheduledDelayMs !== null &&
        delayMs >= this.continuationScheduledDelayMs
      ) {
        return;
      }
      this.clearContinuationTimer();
    } else if (this.continuationTimer) {
      this.clearContinuationTimer();
    }

    this.continuationScheduledFor = goalId;
    this.continuationScheduledDelayMs = delayMs;
    this.continuationTimer = this.deps.scheduleTimer(ctx, delayMs, () => {
      this.continuationTimer = null;
      this.continuationScheduledFor = null;
      this.continuationScheduledDelayMs = null;
      this.maybeContinue(ctx);
    });
  };

  maybeContinue = (ctx: ExtensionContext, duringAgentEnd = false): void => {
    const goal = this.deps.getGoal();
    if (!this.canPlanContinuationFor(goal)) {
      return;
    }

    const goalId = goal.goalId;
    if ((!duringAgentEnd && !ctx.isIdle()) || ctx.hasPendingMessages()) {
      this.scheduleContinuationCheck(goalId, ctx, CONTINUATION_RETRY_MS);
      return;
    }

    this.clearContinuationTimer();
    const currentGoal = this.deps.getGoal();
    if (!currentGoal || currentGoal.status !== "active" || currentGoal.goalId !== goalId) {
      return;
    }
    this.sendContinuation(currentGoal);
  };

  maybeContinueAfterCurrentEvent = (ctx: ExtensionContext): void => {
    const goal = this.deps.getGoal();
    if (!this.canPlanContinuationFor(goal)) {
      return;
    }
    this.scheduleContinuationCheck(goal.goalId, ctx, 0);
  };

  canSchedulePostCompactFallbackFor = (
    goal: ThreadGoal | null,
    prepareContinuation?: () => boolean,
  ): goal is ThreadGoal => {
    return Boolean(
      !this.deps.staleQueuedWorkGuard.isBlockingContinuation() &&
      goal &&
      goal.status === "active" &&
      this.continuationQueuedFor !== goal.goalId &&
      !this.hasPendingRecoveryAttention() &&
      (prepareContinuation || !recoveryPhaseBlocksContinuation(this.deps.getRecoveryState().phase)),
    );
  };

  maybeContinueAfterPostCompactFallback = (
    ctx: ExtensionContext,
    options: PostCompactContinuationOptions,
  ): void => {
    this.clearPostCompactContinuationFallback();
    const goal = this.deps.getGoal();
    if (!this.canSchedulePostCompactFallbackFor(goal, options.prepareContinuation)) {
      return;
    }

    const goalId = goal.goalId;
    const runFallback = (): void => {
      this.postCompactContinuationTimer = null;
      const currentGoal = this.deps.getGoal();
      if (!currentGoal || currentGoal.status !== "active" || currentGoal.goalId !== goalId) {
        return;
      }
      if (this.deps.getCurrentTurnIndex() !== options.turnIndex) {
        return;
      }
      if (this.deps.getAgentRunSequence() !== options.agentRunSequence) {
        return;
      }
      if (!ctx.isIdle() || ctx.hasPendingMessages()) {
        this.postCompactContinuationTimer = this.deps.scheduleTimer(
          ctx,
          CONTINUATION_RETRY_MS,
          runFallback,
        );
        return;
      }
      if (options.prepareContinuation && !options.prepareContinuation()) {
        return;
      }
      this.maybeContinue(ctx);
    };

    this.postCompactContinuationTimer = this.deps.scheduleTimer(
      ctx,
      CONTINUATION_RETRY_MS,
      runFallback,
    );
  };
}
