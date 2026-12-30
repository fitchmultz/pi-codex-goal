import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { budgetLimitPrompt } from "./prompts.ts";
import { applyUsage, isAccountableGoal } from "./state.ts";
import { CUSTOM_ENTRY_TYPE, saturatingAddNonNegativeSafeInt, type ThreadGoal } from "./types.ts";
import { isRecord } from "./validation.ts";

export interface AccountingState {
  activeGoalId: string | null;
  /** Response owner stays fixed through pause/resume and replacements; cleared once turn_end accounts it. */
  turnGoalId: string | null;
  lastAccountedAt: number | null;
  lastSampledAt: number | null;
  budgetWarningSentFor: string | null;
}

export interface AssistantUsage {
  input: number;
  output: number;
}

export interface AssistantTurnMessage {
  role: string;
  stopReason?: string;
  usage?: AssistantUsage;
}

export function createAccountingState(): AccountingState {
  return {
    activeGoalId: null,
    turnGoalId: null,
    lastAccountedAt: null,
    lastSampledAt: null,
    budgetWarningSentFor: null,
  };
}

export function assistantTurnTokens(message: AssistantTurnMessage): number {
  if (message.role !== "assistant" || !message.usage) {
    return 0;
  }
  return saturatingAddNonNegativeSafeInt(message.usage.input, message.usage.output);
}

/** Native child IDs extend the calling ID with /n; their usage belongs to its response. */
export function assistantTurnTokensForToolCall(
  entries: readonly unknown[],
  toolCallId: string,
): number {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (!isRecord(entry) || entry["type"] !== "message") {
      continue;
    }
    const message = entry["message"];
    if (!isRecord(message) || message["role"] !== "assistant") {
      continue;
    }
    const { content, usage } = message;
    if (!Array.isArray(content) || !isRecord(usage)) {
      return 0;
    }
    const { input, output } = usage;
    if (
      typeof input !== "number" ||
      !Number.isFinite(input) ||
      typeof output !== "number" ||
      !Number.isFinite(output)
    ) {
      return 0;
    }
    const callsTool = content.some((part: unknown) => {
      if (!isRecord(part) || part["type"] !== "toolCall") {
        return false;
      }
      const id = part["id"];
      return typeof id === "string" && (id === toolCallId || toolCallId.startsWith(`${id}/`));
    });
    return callsTool ? saturatingAddNonNegativeSafeInt(input, output) : 0;
  }
  return 0;
}

export function isAbortedAssistantMessage(message: AssistantTurnMessage): boolean {
  return message.role === "assistant" && message.stopReason === "aborted";
}

export function isToolUseAssistantMessage(message: AssistantTurnMessage): boolean {
  return message.role === "assistant" && message.stopReason === "toolUse";
}

interface GoalAccountingDeps {
  getGoal: () => ThreadGoal | null;
  getAccounting: () => AccountingState;
  applyRuntimeAccountingTransition: (ctx: ExtensionContext, nextGoal: ThreadGoal) => void;
  sendMessage: ExtensionAPI["sendMessage"];
}

export function createGoalAccounting(deps: GoalAccountingDeps): GoalAccounting {
  return new GoalAccounting(deps);
}

class GoalAccounting {
  private readonly deps: GoalAccountingDeps;
  constructor(deps: GoalAccountingDeps) {
    this.deps = deps;
  }

  beginAccounting = (newTurn = true): void => {
    const goal = this.deps.getGoal();
    const accounting = this.deps.getAccounting();
    if (newTurn) {
      accounting.turnGoalId = goal?.status === "active" ? goal.goalId : null;
    }
    if (!goal || goal.status !== "active") {
      accounting.activeGoalId = null;
      accounting.lastAccountedAt = null;
      accounting.lastSampledAt = null;
      return;
    }

    const now = Date.now();
    // Carry unfinished milliseconds without charging the gap before this turn.
    const remainder =
      accounting.activeGoalId === goal.goalId &&
      accounting.lastAccountedAt !== null &&
      accounting.lastSampledAt !== null
        ? accounting.lastSampledAt - accounting.lastAccountedAt
        : 0;
    accounting.activeGoalId = goal.goalId;
    accounting.lastAccountedAt = now - remainder;
    accounting.lastSampledAt = now;
  };

  private ensureActiveAccounting(goalId: string): boolean {
    const accounting = this.deps.getAccounting();
    if (accounting.activeGoalId !== goalId) {
      // Re-arm elapsed time without changing the response owner.
      this.beginAccounting(false);
    }
    return accounting.activeGoalId === goalId;
  }

  private accountElapsed(): number {
    const accounting = this.deps.getAccounting();
    const now = Date.now();
    const lastAccountedAt = accounting.lastAccountedAt ?? now;
    const elapsed = Math.floor((now - lastAccountedAt) / 1000);
    accounting.lastAccountedAt = elapsed < 0 ? now : lastAccountedAt + elapsed * 1000;
    accounting.lastSampledAt = now;
    return elapsed;
  }

  private warnBudgetLimit(goal: ThreadGoal): void {
    const accounting = this.deps.getAccounting();
    if (accounting.budgetWarningSentFor === goal.goalId) {
      return;
    }
    accounting.budgetWarningSentFor = goal.goalId;
    this.deps.sendMessage(
      {
        customType: CUSTOM_ENTRY_TYPE,
        content: budgetLimitPrompt(goal),
        display: false,
        details: { kind: "budget_limit", goalId: goal.goalId },
      },
      { triggerTurn: true, deliverAs: "steer" },
    );
  }

  accountProgress = (
    ctx: ExtensionContext,
    allowBudgetSteering: boolean,
    completedTurnTokens = 0,
    accountBudgetLimited = false,
  ): void => {
    const goal = this.deps.getGoal();
    const accounting = this.deps.getAccounting();
    if (!isAccountableGoal(goal, accountBudgetLimited)) {
      this.beginAccounting(false);
      return;
    }
    if (!this.ensureActiveAccounting(goal.goalId)) {
      return;
    }
    const elapsed = this.accountElapsed();
    const tokens = accounting.turnGoalId === goal.goalId ? completedTurnTokens : 0;
    const result = applyUsage(goal, tokens, elapsed, {
      expectedGoalId: accounting.activeGoalId,
      accountBudgetLimited,
    });
    if (!result.changed || !result.goal) {
      return;
    }

    this.deps.applyRuntimeAccountingTransition(ctx, result.goal);

    if (allowBudgetSteering && result.crossedBudget) {
      this.warnBudgetLimit(result.goal);
    }
  };
}
