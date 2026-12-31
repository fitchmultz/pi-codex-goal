import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentToolResult,
} from "@earendil-works/pi-coding-agent";

import { deferSessionShutdown } from "./native-fixture.ts";

export const TOKEN_BUDGET_POLICY_ENV = "PI_CODEX_GOAL_TOKEN_BUDGET_POLICY";

export interface LoadedPackage {
  loader: DefaultResourceLoader;
  cwd: string;
  agentDir: string;
  sessionsDir: string;
  settingsManager: SettingsManager;
}

export interface PackageSession {
  session: AgentSession;
  sessionManager: SessionManager;
  sessionFile: string;
  callTool: (name: string, params: Record<string, unknown>) => Promise<AgentToolResult<unknown>>;
}

export function createTempRoot(teardown: AsyncDisposableStack, prefix: string): string {
  return teardown.use(mkdtempDisposableSync(join(tmpdir(), prefix))).path;
}

export function copyPackageSource(root: string): string {
  const packageRoot = join(root, "package");
  mkdirSync(packageRoot, { recursive: true });
  // No build output or adjacent dependencies: these must come from Pi itself.
  for (const entry of ["package.json", "package-lock.json", "src", "extensions", "prompts"]) {
    if (existsSync(entry)) {
      cpSync(entry, join(packageRoot, entry), { recursive: true });
    }
  }
  return packageRoot;
}

export async function withBudgetPolicyEnv<T>(
  policy: string | undefined,
  action: () => Promise<T>,
): Promise<T> {
  const previous = process.env[TOKEN_BUDGET_POLICY_ENV];
  try {
    if (policy === undefined) {
      delete process.env[TOKEN_BUDGET_POLICY_ENV];
    } else {
      process.env[TOKEN_BUDGET_POLICY_ENV] = policy;
    }
    return await action();
  } finally {
    if (previous === undefined) {
      delete process.env[TOKEN_BUDGET_POLICY_ENV];
    } else {
      process.env[TOKEN_BUDGET_POLICY_ENV] = previous;
    }
  }
}

export function runIsolatedCommand(
  command: string,
  args: string[],
  cwd: string,
  extraEnv: Record<string, string> = {},
): string {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    ...extraEnv,
  };
  delete env[TOKEN_BUDGET_POLICY_ENV];

  const npmExecPath = env["npm_execpath"];
  let result;
  if (command === "npm" && npmExecPath !== undefined) {
    result = spawnSync(process.execPath, [npmExecPath, ...args], { cwd, env, encoding: "utf8" });
  } else if (command === "npm" && process.platform === "win32") {
    throw new Error("Run package-loading tests through npm on Windows so npm_execpath is set.");
  } else {
    result = spawnSync(command, args, { cwd, env, encoding: "utf8" });
  }
  assert.equal(result.status, 0, result.error?.message ?? result.stderr + result.stdout);
  return result.stdout;
}

export async function loadIsolatedPackage(
  root: string,
  packageRoot: string,
  policy?: string,
): Promise<LoadedPackage> {
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  const sessionsDir = join(root, "sessions");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });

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
  await withBudgetPolicyEnv(policy, () => loader.reload());
  return { loader, cwd, agentDir, sessionsDir, settingsManager };
}

export async function createPackageSession(
  teardown: AsyncDisposableStack,
  loaded: LoadedPackage,
): Promise<PackageSession> {
  const modelRuntime = await ModelRuntime.create({
    allowModelNetwork: false,
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  teardown.defer(() => modelRuntime.dispose());

  const sessionManager = SessionManager.create(loaded.cwd, loaded.sessionsDir);
  const sessionFile = sessionManager.getSessionFile();
  assert.ok(sessionFile !== undefined && sessionFile.length > 0);
  writeFileSync(sessionFile, `${JSON.stringify(sessionManager.getHeader())}\n`);
  sessionManager.setSessionFile(sessionFile);

  const { session } = await createAgentSession({
    cwd: loaded.cwd,
    agentDir: loaded.agentDir,
    modelRuntime,
    noTools: "builtin",
    resourceLoader: loaded.loader,
    sessionManager,
    settingsManager: loaded.settingsManager,
  });
  deferSessionShutdown(teardown, session);

  const runner = session.extensionRunner;
  const callTool = async (
    name: string,
    params: Record<string, unknown>,
  ): Promise<AgentToolResult<unknown>> => {
    const tool = runner.getToolDefinition(name);
    assert.ok(tool, `Expected tool ${name}`);
    return tool.execute(
      name,
      params,
      undefined,
      undefined,
      runner.createToolContext(name, runner.createContext().signal),
    );
  };

  return { session, sessionManager, sessionFile, callTool };
}

export async function assertPackageDiscoveryAndLifecycle(
  teardown: AsyncDisposableStack,
  root: string,
  packageRoot: string,
): Promise<void> {
  const loadedPackage = await loadIsolatedPackage(root, packageRoot);
  const loaded = loadedPackage.loader.getExtensions();
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1, "package must discover exactly one extension");
  assert.equal(loaded.extensions[0]?.resolvedPath.endsWith(join("extensions", "index.ts")), true);
  assert.equal(loaded.extensions[0].commands.has("goal"), true);
  assert.deepEqual(
    loadedPackage.loader.getPrompts().prompts.map((prompt) => prompt.name),
    ["create-goal"],
  );

  const { session, callTool } = await createPackageSession(teardown, loadedPackage);
  assert.deepEqual(
    session.getActiveToolNames().sort((a, b) => a.localeCompare(b)),
    ["create_goal", "get_goal", "update_goal"],
  );

  const created = await callTool("create_goal", { objective: "Verify the installed package" });
  assert.partialDeepStrictEqual(created.details, {
    goal: { objective: "Verify the installed package", status: "active", tokenBudget: null },
    remainingTokens: null,
  });
  assert.partialDeepStrictEqual((await callTool("get_goal", {})).details, {
    goal: { status: "active" },
  });
  assert.partialDeepStrictEqual((await callTool("update_goal", { status: "complete" })).details, {
    goal: { status: "complete" },
  });
  assert.partialDeepStrictEqual((await callTool("get_goal", {})).details, {
    goal: { status: "complete" },
  });
}
