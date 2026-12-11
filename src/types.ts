import { Type, type Static } from "typebox";

export const CUSTOM_ENTRY_TYPE = "pi-codex-goal";
export const MAX_OBJECTIVE_CHARS = 8000;

const nonNegativeSafeIntSchema = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

function nonNegativeInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

export function saturatingAddNonNegativeSafeInt(a: number, b: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, nonNegativeInteger(a) + nonNegativeInteger(b));
}

// Legacy pre-#87 version-1 goals could store positive integer budgets above MAX_SAFE_INTEGER;
// new goals are still bounded by validateTokenBudget().
const persistedTokenBudgetSchema = Type.Integer({ minimum: 0 });
export const goalUsageSchema = Type.Object({
  tokensUsed: nonNegativeSafeIntSchema,
  activeSeconds: nonNegativeSafeIntSchema,
});
export type GoalUsage = Static<typeof goalUsageSchema>;

const activeStatus = Type.Literal("active");
const budgetLimitedStatus = Type.Literal("budgetLimited");
export const runtimeUsageGoalStatusSchema = Type.Union([activeStatus, budgetLimitedStatus]);
export type RuntimeUsageGoalStatus = Static<typeof runtimeUsageGoalStatusSchema>;

export const goalStatusSchema = Type.Union([
  activeStatus,
  Type.Literal("paused"),
  Type.Literal("blocked"),
  Type.Literal("waiting"),
  budgetLimitedStatus,
  Type.Literal("complete"),
]);
export type GoalStatus = Static<typeof goalStatusSchema>;

export const threadGoalSchema = Type.Object({
  goalId: Type.String(),
  objective: Type.String(),
  status: goalStatusSchema,
  blockedReason: Type.Optional(Type.String()),
  waitingReason: Type.Optional(Type.String()),
  tokenBudget: Type.Union([Type.Null(), persistedTokenBudgetSchema]),
  usage: goalUsageSchema,
  createdAt: Type.Number(),
  updatedAt: Type.Number(),
});
export type ThreadGoal = Static<typeof threadGoalSchema>;

const runtimeSource = Type.Literal("runtime");
const goalEntrySourceSchema = Type.Union([
  Type.Literal("command"),
  Type.Literal("tool"),
  runtimeSource,
]);
export type GoalEntrySource = Static<typeof goalEntrySourceSchema>;

const journalEntryFields = { version: Type.Literal(1), at: Type.Number() };
// Older set and clear entries may omit their source.
const optionalGoalEntrySource = Type.Optional(goalEntrySourceSchema);
export const goalCustomEntrySchema = Type.Union([
  Type.Object({
    ...journalEntryFields,
    kind: Type.Literal("set"),
    source: optionalGoalEntrySource,
    goal: threadGoalSchema,
  }),
  Type.Object({
    ...journalEntryFields,
    kind: Type.Literal("usage"),
    source: runtimeSource,
    goalId: Type.String(),
    status: runtimeUsageGoalStatusSchema,
    usage: goalUsageSchema,
    updatedAt: Type.Number(),
  }),
  Type.Object({
    ...journalEntryFields,
    kind: Type.Literal("clear"),
    source: optionalGoalEntrySource,
    clearedGoalId: Type.Union([Type.Null(), Type.String()]),
  }),
  Type.Object({
    ...journalEntryFields,
    kind: Type.Literal("host_overflow_cap_reset"),
    active: Type.Boolean(),
  }),
]);
export type GoalCustomEntry = Static<typeof goalCustomEntrySchema>;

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
