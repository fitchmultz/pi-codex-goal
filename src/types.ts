import { Type, type Static } from "typebox";

export const CUSTOM_ENTRY_TYPE = "pi-codex-goal";
export const MAX_OBJECTIVE_CHARS = 8000;

export type GoalStatus = "active" | "paused" | "blocked" | "waiting" | "budgetLimited" | "complete";

const usageCounter = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export const goalUsageSchema = Type.Object({
  tokensUsed: usageCounter,
  activeSeconds: usageCounter,
});
export type GoalUsage = Static<typeof goalUsageSchema>;

export interface ThreadGoal {
  goalId: string;
  objective: string;
  status: GoalStatus;
  blockedReason?: string | undefined;
  waitingReason?: string | undefined;
  tokenBudget: number | null;
  usage: GoalUsage;
  createdAt: number;
  updatedAt: number;
}

export type GoalEntrySource = "command" | "tool" | "runtime";

export type RuntimeUsageGoalStatus = Extract<GoalStatus, "active" | "budgetLimited">;

export type GoalCustomEntry =
  | {
      version: 1;
      kind: "set";
      source: GoalEntrySource;
      goal: ThreadGoal;
      at: number;
    }
  | {
      version: 1;
      kind: "usage";
      source: "runtime";
      goalId: string;
      status: RuntimeUsageGoalStatus;
      usage: GoalUsage;
      updatedAt: number;
      at: number;
    }
  | {
      version: 1;
      kind: "clear";
      source: GoalEntrySource;
      clearedGoalId: string | null;
      at: number;
    }
  | {
      version: 1;
      kind: "host_overflow_cap_reset";
      active: boolean;
      at: number;
    };

export interface GoalResult {
  ok: boolean;
  message: string;
  goal: ThreadGoal | null;
}

export interface GoalSnapshot {
  goal: ThreadGoal | null;
  hasGoal: boolean;
}

export interface SessionEntryLike {
  type: string;
  customType?: string;
  data?: unknown;
}
