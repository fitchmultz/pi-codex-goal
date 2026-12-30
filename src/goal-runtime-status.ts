import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { truncateToWidth } from "@earendil-works/pi-tui";

import { formatFooterStatus, formatGoalObjective } from "./format.ts";
import type { GoalRecoveryMachineState } from "./recovery-machine.ts";
import type { ThreadGoal } from "./types.ts";

export interface StatusContext {
  mode: ExtensionContext["mode"];
  ui: Pick<ExtensionContext["ui"], "setStatus" | "setWidget" | "theme">;
}

interface GoalRuntimeStatusDeps {
  getGoalForDisplay: () => ThreadGoal | null;
  getGoalStatus: () => ThreadGoal["status"] | null;
  getRecoveryAttention: () => GoalRecoveryMachineState["attention"];
  isProviderLimitAutoResumeScheduled: (goalId: string) => boolean;
}

function formatFooterStatusForRuntime(deps: GoalRuntimeStatusDeps): string | undefined {
  const goal = deps.getGoalForDisplay();
  return formatFooterStatus(
    goal,
    deps.getRecoveryAttention(),
    goal ? deps.isProviderLimitAutoResumeScheduled(goal.goalId) : false,
  );
}

export interface GoalRuntimeStatus {
  refreshUi: (ctx: StatusContext) => void;
  stopStatusRefresh: () => void;
}

function objectiveColor(goal: ThreadGoal | null): "accent" | "error" | "warning" {
  if (goal?.status === "active") {
    return "accent";
  }
  return goal?.status === "budgetLimited" ? "error" : "warning";
}

export function createGoalRuntimeStatus(deps: GoalRuntimeStatusDeps): GoalRuntimeStatus {
  let statusContext: StatusContext | null = null;
  let statusRefreshTimer: ReturnType<typeof setInterval> | null = null;

  const stopStatusRefresh = (): void => {
    statusContext = null;
    if (statusRefreshTimer !== null) {
      clearInterval(statusRefreshTimer);
      statusRefreshTimer = null;
    }
  };

  const syncStatusRefresh = (ctx: StatusContext): void => {
    if (deps.getGoalStatus() !== "active") {
      stopStatusRefresh();
      return;
    }
    statusContext = ctx;
    if (statusRefreshTimer !== null) {
      return;
    }
    // Refresh live elapsed time for active goals without redrawing the objective widget.
    statusRefreshTimer = setInterval(() => {
      try {
        if (!statusContext || deps.getGoalStatus() !== "active") {
          stopStatusRefresh();
          return;
        }
        statusContext.ui.setStatus("codex-goal", formatFooterStatusForRuntime(deps));
      } catch {
        stopStatusRefresh();
      }
    }, 1_000);
    statusRefreshTimer.unref();
  };

  const refreshUi = (ctx: StatusContext): void => {
    ctx.ui.setStatus("codex-goal", formatFooterStatusForRuntime(deps));
    if (ctx.mode === "tui") {
      const goal = deps.getGoalForDisplay();
      const objective = formatGoalObjective(goal);
      const color = objectiveColor(goal);
      ctx.ui.setWidget(
        "codex-goal-objective",
        objective === undefined
          ? undefined
          : () => ({
              render: (width) => [truncateToWidth(ctx.ui.theme.fg(color, objective), width, "…")],
              invalidate() {
                /* The render function reads live theme and width; no cached output. */
              },
            }),
        { placement: "belowEditor" },
      );
    }
    syncStatusRefresh(ctx);
  };

  return {
    refreshUi,
    stopStatusRefresh,
  };
}
