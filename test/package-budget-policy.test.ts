import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test as nodeTest } from "node:test";

import { validateToolArguments, type ToolCall } from "@earendil-works/pi-ai";

import { isRecord } from "../src/validation.ts";
import {
  copyPackageSource,
  createPackageSession,
  createTempRoot,
  loadIsolatedPackage,
} from "./support/package-fixture.ts";

function persistedGoalEntries(journal: string): unknown[] {
  return journal
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line): unknown => JSON.parse(line))
    .filter((entry) => isRecord(entry) && entry["customType"] === "pi-codex-goal");
}

async function verifyBudgetPolicy(policy?: string): Promise<void> {
  await using teardown = new AsyncDisposableStack();
  const root = createTempRoot(teardown, "pi-goal-policy-");
  const packageRoot = copyPackageSource(root);
  const minimumBudget = policy === undefined || policy === "disabled" ? 500_000 : Number(policy);
  const disabled = policy === "disabled";
  const budgetError = disabled
    ? /Explicit token budgets are disabled/
    : new RegExp(`integer of at least ${minimumBudget}`);

  const loadedPackage = await loadIsolatedPackage(root, packageRoot, policy);
  assert.deepEqual(loadedPackage.loader.getExtensions().errors, []);
  const { session, sessionManager, sessionFile, callTool } = await createPackageSession(
    teardown,
    loadedPackage,
  );
  const runner = session.extensionRunner;
  const createGoal = runner.getToolDefinition("create_goal");
  assert.ok(createGoal);

  const validateCreate = (args: ToolCall["arguments"]): unknown =>
    validateToolArguments(createGoal, {
      type: "toolCall",
      id: "create",
      name: "create_goal",
      arguments: args,
    });

  const rejectBudget = async (args: ToolCall["arguments"]): Promise<void> => {
    const before = await callTool("get_goal", {});
    const entries = structuredClone(sessionManager.getEntries());
    const persisted = readFileSync(sessionFile, "utf8");
    assert.throws(() => validateCreate(args), /token_budget/);
    // Direct execution bypasses Pi's schema validation (as tool_call mutations can).
    await assert.rejects(() => callTool("create_goal", args), budgetError);
    assert.deepEqual(await callTool("get_goal", {}), before);
    assert.deepEqual(sessionManager.getEntries(), entries);
    assert.equal(readFileSync(sessionFile, "utf8"), persisted);
  };

  assert.partialDeepStrictEqual(createGoal.parameters, {
    additionalProperties: false,
    required: ["objective"],
  });
  if (!disabled) {
    assert.partialDeepStrictEqual(createGoal.parameters, {
      properties: { token_budget: { type: "integer", minimum: minimumBudget } },
    });
  }
  assert.throws(
    () => validateCreate({ objective: "Misspelled budget", tokens_budget: minimumBudget }),
    /tokens_budget: unknown field/,
  );
  for (const [name, args] of [
    ["get_goal", { reaosn: "unexpected" }],
    ["update_goal", { status: "complete", reaosn: "misspelled" }],
  ] as const) {
    const tool = runner.getToolDefinition(name);
    assert.ok(tool);
    assert.partialDeepStrictEqual(tool.parameters, { additionalProperties: false });
    assert.throws(
      () =>
        validateToolArguments(tool, {
          type: "toolCall",
          id: name,
          name,
          arguments: args,
        }),
      /reaosn: unknown field/,
    );
  }

  await rejectBudget({ objective: "Too small", token_budget: minimumBudget - 1 });
  await rejectBudget({
    objective: "Too small after native conversion",
    token_budget: minimumBudget - 0.5,
  });

  const unlimited = { objective: "Verify policy behavior" };
  assert.deepEqual(validateCreate(unlimited), unlimited);
  assert.partialDeepStrictEqual((await callTool("create_goal", unlimited)).details, {
    goal: { objective: unlimited.objective, status: "active", tokenBudget: null },
    remainingTokens: null,
  });
  await callTool("update_goal", { status: "complete" });
  await rejectBudget({ objective: "Too small after completion", token_budget: minimumBudget - 1 });

  const minimum = { objective: "Exact minimum", token_budget: minimumBudget };
  if (disabled) {
    for (const value of [1, 500_000, Number.MAX_SAFE_INTEGER, null]) {
      await rejectBudget({ objective: "Disabled explicit budget", token_budget: value });
    }
  } else {
    assert.deepEqual(validateCreate(minimum), minimum);
    // Pi truncates numeric fractions before validation; raw execution still requires an integer.
    const fractional = { ...minimum, token_budget: minimumBudget + 0.5 };
    assert.deepEqual(validateCreate(fractional), minimum);
    await assert.rejects(() => callTool("create_goal", fractional), budgetError);
    assert.partialDeepStrictEqual((await callTool("create_goal", minimum)).details, {
      goal: { objective: minimum.objective, status: "active", tokenBudget: minimumBudget },
      remainingTokens: minimumBudget,
    });
  }

  const savedGoal = {
    goalId: "saved-small-budget",
    objective: "Keep the saved goal unchanged",
    status: "active",
    tokenBudget: 123,
    usage: { tokensUsed: 50, activeSeconds: 7 },
    createdAt: 1,
    updatedAt: 2,
  };
  sessionManager.appendCustomEntry("pi-codex-goal", {
    version: 1,
    kind: "set",
    source: "tool",
    goal: savedGoal,
    at: 2,
  });
  const persisted = readFileSync(sessionFile, "utf8");
  sessionManager.setSessionFile(sessionFile);
  await runner.emit({ type: "session_start", reason: "reload" });

  assert.partialDeepStrictEqual((await callTool("get_goal", {})).details, {
    goal: {
      goalId: savedGoal.goalId,
      objective: savedGoal.objective,
      status: "active",
      tokenBudget: 123,
      tokensUsed: 50,
      timeUsedSeconds: 7,
      createdAt: 1,
      updatedAt: 2,
    },
    remainingTokens: 73,
  });
  const afterReload = readFileSync(sessionFile, "utf8");
  assert.ok(afterReload.startsWith(persisted), "reload must preserve every existing journal byte");
  assert.deepEqual(
    persistedGoalEntries(afterReload),
    persistedGoalEntries(persisted),
    "reload must not migrate or rewrite saved goals",
  );

  await rejectBudget({
    objective: "Too small replacement",
    token_budget: minimumBudget - 1,
    replace_existing: true,
  });
  if (!disabled) {
    const replacement = { ...minimum, replace_existing: true };
    assert.deepEqual(validateCreate(replacement), replacement);
    assert.partialDeepStrictEqual((await callTool("create_goal", replacement)).details, {
      goal: { objective: minimum.objective, status: "active", tokenBudget: minimumBudget },
      remainingTokens: minimumBudget,
    });
  }
  assert.partialDeepStrictEqual(
    (await callTool("create_goal", { ...unlimited, replace_existing: true })).details,
    {
      goal: { objective: unlimited.objective, status: "active", tokenBudget: null },
      remainingTokens: null,
    },
  );
}

nodeTest(
  "default budget policy enforces strict schemas, direct execution, and saved-goal reload",
  async () => {
    await verifyBudgetPolicy();
  },
);

nodeTest(
  "numeric budget policy enforces configured minimum without changing smaller saved goals",
  async () => {
    await verifyBudgetPolicy("200");
  },
);

nodeTest(
  "disabled budget policy rejects explicit budgets without changing saved goals",
  async () => {
    await verifyBudgetPolicy("disabled");
  },
);

nodeTest(
  "invalid budget policy fails extension loading instead of weakening the guard",
  async () => {
    await using teardown = new AsyncDisposableStack();
    const root = createTempRoot(teardown, "pi-goal-invalid-policy-");
    const { loader } = await loadIsolatedPackage(root, copyPackageSource(root), "unlimited");
    const loaded = loader.getExtensions();
    assert.equal(loaded.extensions.length, 0);
    assert.equal(loaded.errors.length, 1);
    const [error] = loaded.errors;
    assert.ok(error);
    assert.match(
      error.error,
      /PI_CODEX_GOAL_TOKEN_BUDGET_POLICY must be a positive safe integer or disabled/,
    );
  },
);
