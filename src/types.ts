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

const persistedTokenBudgetSchema = Type.Integer({
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
});
export const goalUsageSchema = Type.Object({
  tokensUsed: nonNegativeSafeIntSchema,
  activeSeconds: nonNegativeSafeIntSchema,
});
export type GoalUsage = Static<typeof goalUsageSchema>;

const activeStatus = Type.Literal("active");
const budgetLimitedStatus = Type.Literal("budgetLimited");
export const runtimeUsageGoalStatusSchema = Type.Union([activeStatus, budgetLimitedStatus]);

export const goalStatusSchema = Type.Union([
  activeStatus,
  Type.Literal("paused"),
  Type.Literal("blocked"),
  Type.Literal("waiting"),
  budgetLimitedStatus,
  Type.Literal("complete"),
]);
export type GoalStatus = Static<typeof goalStatusSchema>;

export const UPDATE_GOAL_STATUSES = [
  "complete",
  "blocked",
  "waiting",
] as const satisfies readonly GoalStatus[];
export type UpdateGoalStatus = (typeof UPDATE_GOAL_STATUSES)[number];

const nonBlankStringSchema = Type.String({ pattern: "\\S" });
export const threadGoalSchema = Type.Object({
  goalId: nonBlankStringSchema,
  objective: Type.String({ pattern: "\\S", maxLength: MAX_OBJECTIVE_CHARS }),
  status: goalStatusSchema,
  blockedReason: Type.Optional(nonBlankStringSchema),
  waitingReason: Type.Optional(nonBlankStringSchema),
  tokenBudget: Type.Union([Type.Null(), persistedTokenBudgetSchema]),
  usage: goalUsageSchema,
  createdAt: nonNegativeSafeIntSchema,
  updatedAt: nonNegativeSafeIntSchema,
});
export type ThreadGoal = Static<typeof threadGoalSchema>;

const runtimeSource = Type.Literal("runtime");
const goalEntrySourceSchema = Type.Union([
  Type.Literal("command"),
  Type.Literal("tool"),
  runtimeSource,
]);
export type GoalEntrySource = Static<typeof goalEntrySourceSchema>;

const journalEntryFields = { version: Type.Literal(1), at: nonNegativeSafeIntSchema };
export const goalCustomEntrySchema = Type.Union([
  Type.Object({
    ...journalEntryFields,
    kind: Type.Literal("set"),
    source: goalEntrySourceSchema,
    goal: threadGoalSchema,
  }),
  Type.Object({
    ...journalEntryFields,
    kind: Type.Literal("usage"),
    source: runtimeSource,
    goalId: nonBlankStringSchema,
    status: runtimeUsageGoalStatusSchema,
    usage: goalUsageSchema,
    updatedAt: nonNegativeSafeIntSchema,
  }),
  Type.Object({
    ...journalEntryFields,
    kind: Type.Literal("clear"),
    source: goalEntrySourceSchema,
    clearedGoalId: Type.Union([Type.Null(), nonBlankStringSchema]),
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
