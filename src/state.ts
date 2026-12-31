import { randomUUID } from "node:crypto";
import { Compile } from "typebox/compile";

import {
  CUSTOM_ENTRY_TYPE,
  MAX_OBJECTIVE_CHARS,
  goalCustomEntrySchema,
  runtimeUsageGoalStatusSchema,
  saturatingAddNonNegativeSafeInt,
  type GoalCustomEntry,
  type GoalEntrySource,
  type GoalResult,
  type GoalSnapshot,
  type GoalStatus,
  type GoalUsage,
  type ThreadGoal,
} from "./types.ts";
import { isRecord } from "./validation.ts";

interface SessionEntryLike {
  type: string;
  customType?: string;
  data?: unknown;
}

export const MIN_TOKEN_BUDGET = 500_000;
export type TokenBudgetPolicy = number | "disabled";

const goalCustomEntryValidator = Compile(goalCustomEntrySchema);
const runtimeUsageGoalStatusValidator = Compile(runtimeUsageGoalStatusSchema);

export function parseTokenBudgetPolicy(value: string | undefined): TokenBudgetPolicy {
  if (value === undefined) {
    return MIN_TOKEN_BUDGET;
  }
  if (value === "disabled") {
    return value;
  }
  const minimum = Number(value);
  if (/^[0-9]+$/.test(value) && Number.isSafeInteger(minimum) && minimum > 0) {
    return minimum;
  }
  throw new Error("PI_CODEX_GOAL_TOKEN_BUDGET_POLICY must be a positive safe integer or disabled.");
}

export interface ApplyUsageOptions {
  expectedGoalId?: string | null;
  accountBudgetLimited?: boolean;
}

function unixSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function goalUpdatedAt(current: ThreadGoal): number {
  return Math.max(current.updatedAt, unixSeconds());
}

export function cloneUsage(usage: GoalUsage): GoalUsage {
  return { ...usage };
}

export function cloneGoal(goal: ThreadGoal): ThreadGoal {
  return {
    ...goal,
    usage: cloneUsage(goal.usage),
  };
}

export function goalsEquivalent(left: ThreadGoal, right: ThreadGoal): boolean {
  return (
    left.goalId === right.goalId &&
    left.objective === right.objective &&
    left.status === right.status &&
    left.blockedReason === right.blockedReason &&
    left.waitingReason === right.waitingReason &&
    left.tokenBudget === right.tokenBudget &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt &&
    left.usage.tokensUsed === right.usage.tokensUsed &&
    left.usage.activeSeconds === right.usage.activeSeconds
  );
}

export function validateObjective(objective: string): string | null {
  const trimmed = objective.trim();
  if (trimmed.length === 0) {
    return "Objective must not be empty.";
  }
  if (Array.from(trimmed).length > MAX_OBJECTIVE_CHARS) {
    return `Objective must be ${MAX_OBJECTIVE_CHARS} characters or fewer.`;
  }
  return null;
}

export function validateTokenBudget(
  tokenBudget: number | null | undefined,
  policy: TokenBudgetPolicy = MIN_TOKEN_BUDGET,
): string | null {
  if (tokenBudget === null || tokenBudget === undefined) {
    return null;
  }
  if (policy === "disabled") {
    return "Explicit token budgets are disabled; omit token_budget for unlimited.";
  }
  if (!Number.isInteger(tokenBudget) || tokenBudget < policy) {
    return `Token budget must be an integer of at least ${policy}.`;
  }
  if (!Number.isSafeInteger(tokenBudget)) {
    return `Token budget must not exceed ${Number.MAX_SAFE_INTEGER}.`;
  }
  return null;
}

export function statusAfterBudgetLimit(
  status: GoalStatus,
  tokensUsed: number,
  tokenBudget: number | null,
): GoalStatus {
  if (status === "active" && tokenBudget !== null && tokensUsed >= tokenBudget) {
    return "budgetLimited";
  }
  return status;
}

export function createThreadGoal(
  objective: string,
  tokenBudget?: number | null,
  now = unixSeconds(),
): ThreadGoal {
  return {
    goalId: randomUUID(),
    objective: objective.trim(),
    status: "active",
    tokenBudget: tokenBudget ?? null,
    usage: {
      tokensUsed: 0,
      activeSeconds: 0,
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function setEntry(
  goal: ThreadGoal,
  source: GoalEntrySource,
  at = unixSeconds(),
): GoalCustomEntry {
  return {
    version: 1,
    kind: "set",
    source,
    goal: cloneGoal(goal),
    at,
  };
}

export function runtimeUsageEntry(goal: ThreadGoal, at = unixSeconds()): GoalCustomEntry {
  if (!runtimeUsageGoalStatusValidator.Check(goal.status)) {
    throw new Error(`Cannot persist ${goal.status} goal as runtime usage entry.`);
  }
  return {
    version: 1,
    kind: "usage",
    source: "runtime",
    goalId: goal.goalId,
    status: goal.status,
    usage: cloneUsage(goal.usage),
    updatedAt: goal.updatedAt,
    at,
  };
}

export function clearEntry(
  clearedGoalId: string | null,
  source: GoalEntrySource,
  at = unixSeconds(),
): GoalCustomEntry {
  return {
    version: 1,
    kind: "clear",
    source,
    clearedGoalId,
    at,
  };
}

export function hostOverflowCapResetEntry(active: boolean, at = unixSeconds()): GoalCustomEntry {
  return {
    version: 1,
    kind: "host_overflow_cap_reset",
    active,
    at,
  };
}

function hasRequiredGoalReason(goal: ThreadGoal): boolean {
  return (
    (goal.status !== "blocked" || goal.blockedReason !== undefined) &&
    (goal.status !== "waiting" || goal.waitingReason !== undefined)
  );
}

function readGoalEntry(
  entry: SessionEntryLike,
  scope: "all" | "identity" = "all",
): GoalCustomEntry | undefined {
  if (entry.type !== "custom" || entry.customType !== CUSTOM_ENTRY_TYPE) {
    return undefined;
  }
  const data = entry.data;
  if (
    scope === "identity" &&
    (!isRecord(data) || (data["kind"] !== "set" && data["kind"] !== "clear"))
  ) {
    return undefined;
  }
  if (
    !goalCustomEntryValidator.Check(data) ||
    (data.kind === "set" && !hasRequiredGoalReason(data.goal))
  ) {
    return undefined;
  }
  return data;
}

/** Only a valid set or clear changes which goal owns a branch prefix. */
export function goalIdBefore(entries: readonly SessionEntryLike[], before: number): string | null {
  for (let index = before - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    const record = entry === undefined ? undefined : readGoalEntry(entry, "identity");
    if (record?.kind === "set") {
      return record.goal.goalId;
    }
    if (record?.kind === "clear") {
      return null;
    }
  }
  return null;
}

function canApplyRuntimeUsageEntry(
  goal: ThreadGoal | null,
  entry: Extract<GoalCustomEntry, { kind: "usage" }>,
): goal is ThreadGoal {
  if (!goal || goal.goalId !== entry.goalId) {
    return false;
  }
  if (!runtimeUsageGoalStatusValidator.Check(goal.status)) {
    return false;
  }
  if (goal.status === "budgetLimited" && entry.status === "active") {
    return false;
  }
  if (
    entry.status === "budgetLimited" &&
    statusAfterBudgetLimit("active", entry.usage.tokensUsed, goal.tokenBudget) !== "budgetLimited"
  ) {
    return false;
  }
  return (
    entry.updatedAt >= goal.updatedAt &&
    entry.usage.tokensUsed >= goal.usage.tokensUsed &&
    entry.usage.activeSeconds >= goal.usage.activeSeconds
  );
}

export function reconstructGoalBranch(entries: Iterable<SessionEntryLike>): {
  snapshot: GoalSnapshot;
  hostOverflowCapNeedsUserReset: boolean;
} {
  let goal: ThreadGoal | null = null;
  let hostOverflowCapNeedsUserReset = false;

  for (const entry of entries) {
    const data = readGoalEntry(entry);
    if (data === undefined) {
      continue;
    }
    switch (data.kind) {
      case "clear":
        goal = null;
        break;
      case "set":
        goal = cloneGoal(data.goal);
        break;
      case "usage":
        if (canApplyRuntimeUsageEntry(goal, data)) {
          goal.status = data.status;
          goal.usage = cloneUsage(data.usage);
          goal.updatedAt = data.updatedAt;
        }
        break;
      case "host_overflow_cap_reset":
        hostOverflowCapNeedsUserReset = data.active;
        break;
    }
  }

  return {
    snapshot: { goal, hasGoal: goal !== null },
    hostOverflowCapNeedsUserReset,
  };
}

export function reconstructGoal(entries: Iterable<SessionEntryLike>): GoalSnapshot {
  return reconstructGoalBranch(entries).snapshot;
}

export function reconstructHostOverflowCapNeedsUserReset(
  entries: Iterable<SessionEntryLike>,
): boolean {
  return reconstructGoalBranch(entries).hostOverflowCapNeedsUserReset;
}

export function createGoal(
  current: ThreadGoal | null,
  objective: string,
  tokenBudget?: number | null,
  policy: TokenBudgetPolicy = MIN_TOKEN_BUDGET,
): GoalResult {
  if (current && current.status !== "complete") {
    return {
      ok: false,
      message:
        "cannot create a new goal because this thread already has a non-complete goal; use update_goal to mark it complete, /goal clear, or /goal <objective> to replace it",
      goal: current,
    };
  }

  const objectiveError = validateObjective(objective);
  if (objectiveError !== null) {
    return { ok: false, message: objectiveError, goal: null };
  }

  const budgetError = validateTokenBudget(tokenBudget, policy);
  if (budgetError !== null) {
    return { ok: false, message: budgetError, goal: null };
  }

  const goal = createThreadGoal(objective, tokenBudget);
  return {
    ok: true,
    message: "Goal created.",
    goal,
  };
}

export function replaceGoal(
  objective: string,
  tokenBudget?: number | null,
  policy: TokenBudgetPolicy = MIN_TOKEN_BUDGET,
): GoalResult {
  const objectiveError = validateObjective(objective);
  if (objectiveError !== null) {
    return { ok: false, message: objectiveError, goal: null };
  }

  const budgetError = validateTokenBudget(tokenBudget, policy);
  if (budgetError !== null) {
    return { ok: false, message: budgetError, goal: null };
  }

  const goal = createThreadGoal(objective, tokenBudget);
  return {
    ok: true,
    message: "Goal set.",
    goal,
  };
}

function completeGoalResult(current: ThreadGoal, status: GoalStatus): GoalResult {
  return status === "complete"
    ? { ok: true, message: "Goal already complete.", goal: current }
    : {
        ok: false,
        message:
          "Completed goals are terminal; use /goal <objective> to replace or /goal clear before changing status.",
        goal: current,
      };
}

function suspendGoal(
  current: ThreadGoal,
  status: "blocked" | "waiting",
  reason?: string,
): GoalResult {
  const waiting = status === "waiting";
  if (current.status !== "active" && current.status !== "paused") {
    return {
      ok: false,
      message: waiting
        ? "Only active or paused goals can wait."
        : "Only active or paused goals can be blocked.",
      goal: current,
    };
  }
  if (typeof reason !== "string" || reason.trim().length === 0) {
    return {
      ok: false,
      message: waiting
        ? "A non-empty reason naming background work that will deliver its own message is required."
        : "A non-empty reason describing the missing input or external dependency is required.",
      goal: current,
    };
  }
  const goal = cloneGoal(current);
  goal.status = status;
  if (waiting) {
    delete goal.blockedReason;
    goal.waitingReason = reason.trim();
  } else {
    goal.blockedReason = reason.trim();
    delete goal.waitingReason;
  }
  goal.updatedAt = goalUpdatedAt(current);
  return {
    ok: true,
    message: waiting
      ? "Goal waiting. New input or a background result will reactivate it; /goal resume also works."
      : "Goal blocked. Use /goal resume when the dependency is resolved.",
    goal,
  };
}

export function canResumeGoal(goal: ThreadGoal): boolean {
  return goal.status === "paused" || goal.status === "blocked" || goal.status === "waiting";
}

function statusChangeError(current: ThreadGoal, status: GoalStatus): string | null {
  if (current.status === "blocked" && status !== "active") {
    return "Goal is blocked; use /goal resume before changing its status or marking it complete.";
  }
  if (status === "paused" && current.status !== "active" && current.status !== "waiting") {
    return "Only active or waiting goals can be paused.";
  }
  if (status === "active" && !canResumeGoal(current)) {
    return "Only paused, blocked, or waiting goals can be resumed.";
  }
  return null;
}

export function updateGoalStatus(
  current: ThreadGoal | null,
  status: GoalStatus,
  reason?: string,
): GoalResult {
  if (!current) {
    return {
      ok: false,
      message: "No active goal exists.",
      goal: null,
    };
  }

  if (current.status === "complete") {
    return completeGoalResult(current, status);
  }
  const error = statusChangeError(current, status);
  if (error !== null) {
    return { ok: false, message: error, goal: current };
  }
  if (status === "waiting" || status === "blocked") {
    return suspendGoal(current, status, reason);
  }
  if (status === "complete") {
    const goal = cloneGoal(current);
    goal.status = "complete";
    delete goal.waitingReason;
    goal.updatedAt = goalUpdatedAt(current);
    return {
      ok: true,
      message: "Goal marked complete.",
      goal,
    };
  }

  const goal = cloneGoal(current);
  delete goal.blockedReason;
  delete goal.waitingReason;
  if (current.status === "budgetLimited" && (status === "active" || status === "paused")) {
    goal.status = "budgetLimited";
  } else {
    goal.status = statusAfterBudgetLimit(status, goal.usage.tokensUsed, goal.tokenBudget);
  }
  goal.updatedAt = goalUpdatedAt(current);

  return {
    ok: true,
    message: `Goal marked ${goal.status}.`,
    goal,
  };
}

export function isAccountableGoal(
  goal: ThreadGoal | null,
  accountBudgetLimited = false,
): goal is ThreadGoal {
  return (
    goal !== null &&
    (goal.status === "active" || (accountBudgetLimited && goal.status === "budgetLimited"))
  );
}

export function applyUsage(
  current: ThreadGoal | null,
  tokensDelta: number,
  activeSecondsDelta: number,
  options: ApplyUsageOptions = {},
): { goal: ThreadGoal | null; changed: boolean; crossedBudget: boolean } {
  if (!isAccountableGoal(current, options.accountBudgetLimited)) {
    return { goal: current, changed: false, crossedBudget: false };
  }

  if ((options.expectedGoalId ?? current.goalId) !== current.goalId) {
    return { goal: current, changed: false, crossedBudget: false };
  }

  const tokensUsed = saturatingAddNonNegativeSafeInt(current.usage.tokensUsed, tokensDelta);
  const activeSeconds = saturatingAddNonNegativeSafeInt(
    current.usage.activeSeconds,
    activeSecondsDelta,
  );
  if (tokensUsed === current.usage.tokensUsed && activeSeconds === current.usage.activeSeconds) {
    return { goal: current, changed: false, crossedBudget: false };
  }

  const { tokenBudget } = current;
  const wasUnderBudget = tokenBudget === null || current.usage.tokensUsed < tokenBudget;
  const goal = {
    ...current,
    usage: { ...current.usage, tokensUsed, activeSeconds },
    status: statusAfterBudgetLimit(current.status, tokensUsed, tokenBudget),
    updatedAt: goalUpdatedAt(current),
  };

  const crossedBudget =
    current.status === "active" && wasUnderBudget && goal.status === "budgetLimited";

  return { goal, changed: true, crossedBudget };
}

export function goalWithLiveUsage(
  current: ThreadGoal | null,
  activeGoalId: string | null,
  lastAccountedAt: number | null,
  now = Date.now(),
): ThreadGoal | null {
  if (
    !current ||
    current.status !== "active" ||
    activeGoalId !== current.goalId ||
    lastAccountedAt === null
  ) {
    return current;
  }

  const activeSeconds = saturatingAddNonNegativeSafeInt(
    current.usage.activeSeconds,
    (now - lastAccountedAt) / 1000,
  );
  if (activeSeconds === current.usage.activeSeconds) {
    return current;
  }

  return { ...current, usage: { ...current.usage, activeSeconds } };
}
