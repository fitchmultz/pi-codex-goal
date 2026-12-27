import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ScheduleGoalTimer } from "./continuation-scheduler.ts";
import { CONTINUATION_RETRY_MS, PROVIDER_LIMIT_AUTO_RESUME_MS } from "./runtime-config.ts";

interface ProviderLimitAutoResumeDeps {
  scheduleTimer: ScheduleGoalTimer;
  resume: (goalId: string, ctx: ExtensionContext) => void;
}

interface ProviderLimitAutoResumeScheduler {
  clear: () => void;
  isScheduledFor: (goalId: string) => boolean;
  schedule: (goalId: string, ctx: ExtensionContext) => void;
}

export function createProviderLimitAutoResumeScheduler(
  deps: ProviderLimitAutoResumeDeps,
): ProviderLimitAutoResumeScheduler {
  let scheduledGoalId: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;

  const clear = (): void => {
    generation += 1;
    scheduledGoalId = null;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (goalId: string, ctx: ExtensionContext): void => {
    clear();
    const timerGeneration = generation;
    scheduledGoalId = goalId;
    const run = (): void => {
      if (timerGeneration !== generation || scheduledGoalId !== goalId) {
        return;
      }
      if (!ctx.isIdle() || ctx.hasPendingMessages()) {
        timer = deps.scheduleTimer(ctx, CONTINUATION_RETRY_MS, run);
        return;
      }
      timer = null;
      scheduledGoalId = null;
      deps.resume(goalId, ctx);
    };
    timer = deps.scheduleTimer(ctx, PROVIDER_LIMIT_AUTO_RESUME_MS, run);
  };

  const isScheduledFor = (goalId: string): boolean => scheduledGoalId === goalId;

  return { clear, isScheduledFor, schedule };
}
