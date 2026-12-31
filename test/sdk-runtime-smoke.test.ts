import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test as nodeTest, type TestContext } from "node:test";

import {
  createAssistantMessageEventStream,
  InMemoryCredentialStore,
  type AssistantMessage,
  type StreamFunction,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";

import goalExtension from "../src/index.ts";
import { CONTINUATION_RETRY_MS } from "../src/runtime-config.ts";
import { reconstructGoal } from "../src/state.ts";
import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import { isRecord } from "../src/validation.ts";
import { deferSessionShutdown } from "./support/native-fixture.ts";

async function createIsolatedSession(t: TestContext, modelId: string): Promise<AgentSession> {
  const teardown = new AsyncDisposableStack();
  t.after(() => teardown.disposeAsync());
  const { path: root } = teardown.use(mkdtempDisposableSync(join(tmpdir(), "pi-goal-sdk-")));
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  mkdirSync(cwd);
  mkdirSync(agentDir);

  const modelRuntime = await ModelRuntime.create({
    allowModelNetwork: false,
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  teardown.defer(() => modelRuntime.dispose());
  modelRuntime.registerProvider("sdk-smoke", { apiKey: "test" });

  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false } });
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noContextFiles: true,
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noPromptTemplates: true,
    extensionFactories: [goalExtension],
  });
  await loader.reload();

  const { session } = await createAgentSession({
    cwd,
    agentDir,
    model: {
      provider: "sdk-smoke",
      id: modelId,
      name: `SDK ${modelId}`,
      api: "openai-completions",
      baseUrl: "http://localhost",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 1_000_000,
      maxTokens: 1_000,
    },
    modelRuntime,
    noTools: "builtin",
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
  });
  deferSessionShutdown(teardown, session);
  return session;
}

function assistantResponse(
  model: Parameters<StreamFunction>[0],
  contextTokens: number,
  content: string | AssistantMessage["content"],
): ReturnType<StreamFunction> {
  const stream = createAssistantMessageEventStream();
  const parts: AssistantMessage["content"] =
    typeof content === "string" ? [{ type: "text", text: content }] : content;
  const stopReason = parts.some((part) => part.type === "toolCall") ? "toolUse" : "stop";
  const message: AssistantMessage = {
    role: "assistant",
    content: parts,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: contextTokens - 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: contextTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
  queueMicrotask(() => {
    stream.push({ type: "start", partial: message });
    stream.push({ type: "done", reason: stopReason, message });
    stream.end();
  });
  return stream;
}

function goalIdFromToolResult(result: unknown): string {
  assert.ok(isRecord(result));
  const { details } = result;
  assert.ok(isRecord(details));
  const { goal } = details;
  assert.ok(isRecord(goal));
  const { goalId } = goal;
  if (typeof goalId !== "string") {
    assert.fail("Expected tool result goal id.");
  }
  return goalId;
}

nodeTest("SDK completion report includes its calling response exactly once", async (t) => {
  const session = await createIsolatedSession(t, "completion");
  let requests = 0;
  session.agent.streamFunction = (model) => {
    requests += 1;
    if (requests > 2) {
      assert.equal(requests, 3, "completed goals must not queue another continuation");
      return assistantResponse(model, 7, "Done");
    }
    return assistantResponse(model, requests === 1 ? 410_000 : 100_000, [
      {
        type: "toolCall",
        id: `call-${requests}`,
        name: requests === 1 ? "get_goal" : "update_goal",
        arguments: requests === 1 ? {} : { status: "complete" },
      },
    ]);
  };

  const runner = session.extensionRunner;
  const createGoal = runner.getToolDefinition("create_goal");
  assert.ok(createGoal);
  await createGoal.execute(
    "create",
    { objective: "ship it", token_budget: 500_000 },
    undefined,
    undefined,
    runner.createToolContext("create", runner.createContext().signal),
  );
  await session.prompt("Complete the goal");

  const entries = session.sessionManager.getBranch();
  const goal = reconstructGoal(entries).goal;
  assert.equal(goal?.status, "complete");
  assert.equal(goal.usage.tokensUsed, 510_000);
  const result = entries.find(
    (entry) =>
      entry.type === "message" &&
      entry.message.role === "toolResult" &&
      entry.message.toolName === "update_goal",
  );
  assert.match(JSON.stringify(result), /tokens used: 510,000 of 500,000/);
  assert.equal(requests, 3);
});

nodeTest(
  "SDK runtime emits a continuation after willRetry compaction when no retry agent starts",
  async (t) => {
    const session = await createIsolatedSession(t, "will-retry");
    let requests = 0;
    session.agent.streamFunction = (model) => {
      requests += 1;
      if (requests === 1) {
        return assistantResponse(model, 10, [
          {
            type: "toolCall",
            id: "complete-after-retry-fallback",
            name: "update_goal",
            arguments: { status: "complete" },
          },
        ]);
      }
      return assistantResponse(model, 5, "Done");
    };
    const runner = session.extensionRunner;
    assert.equal(runner.getToolDefinition("get_goal")?.executionMode, undefined);
    for (const toolName of ["create_goal", "update_goal"]) {
      assert.equal(runner.getToolDefinition(toolName)?.executionMode, "sequential");
    }
    const createGoal = runner.getToolDefinition("create_goal");
    assert.ok(createGoal);
    const result = await createGoal.execute(
      "tool-call",
      { objective: "ship it" },
      undefined,
      undefined,
      runner.createToolContext("tool-call", runner.createContext().signal),
    );
    const goalId = goalIdFromToolResult(result);

    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await runner.emit({
        type: "session_compact",
        compactionEntry: {
          type: "compaction",
          id: "compaction-entry",
          parentId: null,
          timestamp: new Date().toISOString(),
          summary: "compact summary",
          firstKeptEntryId: "entry-1",
          tokensBefore: 100,
        },
        fromExtension: false,
        reason: "manual",
        willRetry: true,
      });
      mock.timers.tick(CONTINUATION_RETRY_MS);
    } finally {
      mock.timers.reset();
    }
    await session.waitForIdle();

    const continuationMessages = session.sessionManager.getEntries().filter((entry) => {
      return (
        entry.type === "custom_message" &&
        entry.customType === CUSTOM_ENTRY_TYPE &&
        "details" in entry &&
        (isRecord(entry.details) ? entry.details["kind"] : undefined) === "continuation"
      );
    });
    assert.equal(continuationMessages.length, 1);
    const continuationMessage = continuationMessages[0];
    assert.ok(continuationMessage && "details" in continuationMessage);
    assert.partialDeepStrictEqual(continuationMessage.details, { kind: "continuation", goalId });
  },
);

nodeTest(
  "SDK runtime rejects misspelled create_goal budget field instead of creating an unbounded goal",
  async (t) => {
    const session = await createIsolatedSession(t, "unknown-field");
    let requests = 0;
    session.agent.streamFunction = (model) => {
      requests += 1;
      if (requests === 1) {
        return assistantResponse(model, 100, [
          {
            type: "toolCall",
            id: "create-misspelled",
            name: "create_goal",
            arguments: { objective: "Bounded work", tokens_budget: 500_000 },
          },
        ]);
      }
      if (requests > 2) {
        assert.fail("rejected create_goal must not create an active goal or queue continuations");
      }
      return assistantResponse(model, 50, "Stopped after validation error");
    };

    await session.prompt("Start a bounded goal");
    const entries = session.sessionManager.getBranch();
    assert.equal(reconstructGoal(entries).goal, null);
    const toolResult = entries.find(
      (entry) =>
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        entry.message.toolName === "create_goal",
    );
    assert.ok(
      toolResult && toolResult.type === "message" && toolResult.message.role === "toolResult",
    );
    assert.equal(toolResult.message.isError, true);
    assert.match(JSON.stringify(toolResult.message.content), /tokens_budget: unknown field/);
    assert.equal(requests, 2);
  },
);
