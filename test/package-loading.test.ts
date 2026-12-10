import assert from "node:assert/strict";
import { isRecord } from "../src/validation.ts";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { test as nodeTest, type TestContext } from "node:test";

import {
  InMemoryCredentialStore,
  validateToolArguments,
  type ToolCall,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

function tempRoot(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "pi-goal-package-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function resolveNpmCli(): string {
  const npmExecPath = process.env.npm_execpath;
  if (
    npmExecPath !== undefined &&
    basename(npmExecPath) === "npm-cli.js" &&
    existsSync(npmExecPath)
  ) {
    return resolve(npmExecPath);
  }
  const dirs = [dirname(process.execPath), ...(process.env.PATH ?? "").split(delimiter)];
  for (const dir of dirs) {
    if (dir === "") {
      continue;
    }
    const bundled = resolve(dir, "node_modules", "npm", "bin", "npm-cli.js");
    if (existsSync(bundled)) {
      return bundled;
    }
    const launcher = join(dir, "npm");
    if (existsSync(launcher)) {
      const resolved = realpathSync(launcher);
      if (basename(resolved) === "npm-cli.js") {
        return resolved;
      }
    }
  }
  throw new Error("Could not locate npm-cli.js next to Node or on PATH");
}

function run(command: string, args: string[], cwd: string): string {
  // Windows .cmd shims require a shell; keep native PATH execution elsewhere.
  const result =
    process.platform === "win32" && command === "npm"
      ? spawnSync(process.execPath, [resolveNpmCli(), ...args], { cwd, encoding: "utf8" })
      : spawnSync(command, args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr + result.stdout);
  return result.stdout;
}

nodeTest("package manifest does not restrict installation by OS", () => {
  const manifest: unknown = JSON.parse(readFileSync("package.json", "utf8"));
  assert.ok(isRecord(manifest));
  assert.equal(manifest.os, undefined);
});

function copySource(root: string): string {
  const packageRoot = join(root, "package");
  mkdirSync(packageRoot);
  // No build output or adjacent dependencies: these must come from Pi itself.
  for (const path of ["package.json", "package-lock.json", "src", "extensions", "prompts"]) {
    if (existsSync(path)) {
      cpSync(path, join(packageRoot, path), { recursive: true });
    }
  }
  return packageRoot;
}

async function checkPackage(
  root: string,
  packageRoot: string,
  policy?: string,
  invalidPolicy = false,
): Promise<void> {
  const minimumBudget = policy === undefined || policy === "disabled" ? 500_000 : Number(policy);
  const disabled = policy === "disabled";
  const budgetError = disabled
    ? /Explicit token budgets are disabled/
    : new RegExp(`integer of at least ${minimumBudget}`);
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  mkdirSync(cwd);
  const settingsManager = SettingsManager.inMemory();
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noContextFiles: true,
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    additionalExtensionPaths: [packageRoot],
  });
  const previousPolicy = process.env.PI_CODEX_GOAL_TOKEN_BUDGET_POLICY;
  try {
    if (policy === undefined) {
      delete process.env.PI_CODEX_GOAL_TOKEN_BUDGET_POLICY;
    } else {
      process.env.PI_CODEX_GOAL_TOKEN_BUDGET_POLICY = policy;
    }
    await loader.reload();
  } finally {
    if (previousPolicy === undefined) {
      delete process.env.PI_CODEX_GOAL_TOKEN_BUDGET_POLICY;
    } else {
      process.env.PI_CODEX_GOAL_TOKEN_BUDGET_POLICY = previousPolicy;
    }
  }
  const loaded = loader.getExtensions();
  if (invalidPolicy) {
    assert.equal(loaded.extensions.length, 0);
    assert.equal(loaded.errors.length, 1);
    const [error] = loaded.errors;
    assert.ok(error);
    assert.match(
      error.error,
      /PI_CODEX_GOAL_TOKEN_BUDGET_POLICY must be a positive safe integer or disabled/,
    );
    return;
  }
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1, "package must discover exactly one extension");
  assert.equal(loaded.extensions[0]?.resolvedPath.endsWith(join("extensions", "index.ts")), true);
  assert.deepEqual(
    loader.getPrompts().prompts.map((prompt) => prompt.name),
    ["create-goal"],
  );
  assert.equal(loaded.extensions[0].commands.has("goal"), true);

  const modelRuntime = await ModelRuntime.create({
    allowModelNetwork: false,
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(agentDir, "models-store.json"),
  });
  const sessionManager = SessionManager.create(cwd, root);
  const sessionFile = sessionManager.getSessionFile();
  assert.ok(sessionFile !== undefined && sessionFile.length > 0);
  writeFileSync(sessionFile, `${JSON.stringify(sessionManager.getHeader())}\n`);
  sessionManager.setSessionFile(sessionFile);
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    noTools: "builtin",
    resourceLoader: loader,
    sessionManager,
    settingsManager,
  });
  const runner = session.extensionRunner;
  try {
    assert.deepEqual(session.getActiveToolNames().sort(), [
      "create_goal",
      "get_goal",
      "update_goal",
    ]);
    const call = async (name: string, params: Record<string, unknown>) => {
      const tool = runner.getToolDefinition(name);
      assert.ok(tool);
      return tool.execute(
        name,
        params,
        undefined,
        undefined,
        runner.createToolContext(name, runner.createContext().signal),
      );
    };
    const createGoal = runner.getToolDefinition("create_goal");
    assert.ok(createGoal);
    const validateCreate = (args: ToolCall["arguments"]): unknown =>
      validateToolArguments(createGoal, {
        type: "toolCall",
        id: "create",
        name: "create_goal",
        arguments: args,
      });
    const rejectBudget = async (args: ToolCall["arguments"]) => {
      const before = await call("get_goal", {});
      const entries = structuredClone(sessionManager.getEntries());
      const persisted = readFileSync(sessionFile, "utf8");
      assert.throws(() => validateCreate(args), /token_budget/);
      // Direct execution bypasses Pi's schema validation (as tool_call mutations can).
      await assert.rejects(() => call("create_goal", args), budgetError);
      assert.deepEqual(await call("get_goal", {}), before);
      assert.deepEqual(sessionManager.getEntries(), entries);
      assert.equal(readFileSync(sessionFile, "utf8"), persisted);
    };
    await rejectBudget({ objective: "Too small", token_budget: minimumBudget - 1 });
    await rejectBudget({
      objective: "Too small after native conversion",
      token_budget: minimumBudget - 0.5,
    });
    assert.partialDeepStrictEqual(createGoal.parameters, {
      additionalProperties: false,
      required: ["objective"],
    });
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
    if (!disabled) {
      assert.partialDeepStrictEqual(createGoal.parameters, {
        properties: { token_budget: { type: "integer", minimum: minimumBudget } },
      });
    }

    const unlimited = { objective: "Verify the installed package" };
    assert.deepEqual(validateCreate(unlimited), unlimited);
    const created = await call("create_goal", unlimited);
    assert.partialDeepStrictEqual(created.details, {
      goal: { objective: unlimited.objective, status: "active", tokenBudget: null },
      remainingTokens: null,
    });
    assert.partialDeepStrictEqual((await call("get_goal", {})).details, {
      goal: { status: "active" },
    });
    assert.partialDeepStrictEqual((await call("update_goal", { status: "complete" })).details, {
      goal: { status: "complete" },
    });
    assert.partialDeepStrictEqual((await call("get_goal", {})).details, {
      goal: { status: "complete" },
    });
    await rejectBudget({
      objective: "Too small after completion",
      token_budget: minimumBudget - 1,
    });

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
      await assert.rejects(() => call("create_goal", fractional), budgetError);
      assert.partialDeepStrictEqual((await call("create_goal", minimum)).details, {
        goal: { objective: minimum.objective, status: "active", tokenBudget: minimumBudget },
        remainingTokens: minimumBudget,
      });
    }

    const legacyGoal = {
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
      goal: legacyGoal,
      at: 2,
    });
    const persisted = readFileSync(sessionFile, "utf8");
    sessionManager.setSessionFile(sessionFile);
    await runner.emit({ type: "session_start", reason: "reload" });
    assert.partialDeepStrictEqual((await call("get_goal", {})).details, {
      goal: {
        goalId: legacyGoal.goalId,
        objective: legacyGoal.objective,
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
    assert.ok(
      afterReload.startsWith(persisted),
      "reload must preserve every existing journal byte",
    );
    const goalEntries = (journal: string) =>
      journal
        .split("\n")
        .filter(Boolean)
        .map((line): unknown => JSON.parse(line))
        .filter((entry) => isRecord(entry) && entry.customType === "pi-codex-goal");
    assert.deepEqual(
      goalEntries(afterReload),
      goalEntries(persisted),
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
      assert.partialDeepStrictEqual((await call("create_goal", replacement)).details, {
        goal: { objective: minimum.objective, status: "active", tokenBudget: minimumBudget },
        remainingTokens: minimumBudget,
      });
    }
    assert.partialDeepStrictEqual(
      (await call("create_goal", { ...unlimited, replace_existing: true })).details,
      {
        goal: { objective: unlimited.objective, status: "active", tokenBudget: null },
        remainingTokens: null,
      },
    );
  } finally {
    await runner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
  }
}

nodeTest(
  "clean local source discovers and executes one goal extension without a build",
  async (t) => {
    const root = tempRoot(t);
    await checkPackage(root, copySource(root));
  },
);

nodeTest(
  "configured budget policies enforce native schema and execution without changing saved goals",
  async (t) => {
    for (const policy of ["100000000", "200", "disabled"]) {
      const root = tempRoot(t);
      await checkPackage(root, copySource(root), policy);
    }
  },
);

nodeTest(
  "invalid budget policies fail extension loading instead of weakening the guard",
  async (t) => {
    for (const policy of ["", "0", "-1", "1.5", "1e6", "unlimited", "9007199254740992"]) {
      const root = tempRoot(t);
      await checkPackage(root, copySource(root), policy, true);
    }
  },
);

nodeTest(
  "Pi Git production install discovers and executes one goal extension without tsc",
  async (t) => {
    const root = tempRoot(t);
    const packageRoot = copySource(root);
    // Pi clones first, then runs npm install --omit=dev (not npm install <git-url>).
    run(
      "npm",
      [
        "install",
        "--omit=dev",
        "--offline",
        "--no-audit",
        "--no-fund",
        "--cache",
        join(root, "npm-cache"),
      ],
      packageRoot,
    );
    assert.equal(existsSync(join(packageRoot, "node_modules", "typescript")), false);
    assert.equal(existsSync(join(packageRoot, "dist")), false);
    await checkPackage(root, packageRoot);
  },
);

nodeTest(
  "npm artifact discovers and executes one TypeScript goal extension without local peers",
  async (t) => {
    const root = tempRoot(t);
    // npm 11 prints an array; npm 12 prints an object keyed by package name.
    const packed: unknown = JSON.parse(
      run("npm", ["pack", "--json", "--pack-destination", root], process.cwd()),
    );
    assert.ok(isRecord(packed));
    const [pack] = Object.values(packed);
    assert.ok(isRecord(pack) && typeof pack.filename === "string");
    run("tar", ["-xzf", pack.filename], root);
    const packageRoot = join(root, "package");
    assert.equal(existsSync(join(packageRoot, "src", "index.ts")), true);
    assert.equal(existsSync(join(packageRoot, "test")), false);
    assert.equal(existsSync(join(packageRoot, "node_modules")), false);
    await checkPackage(root, packageRoot);
  },
);
