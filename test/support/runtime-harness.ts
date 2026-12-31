import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Value } from "typebox/value";
import { getTestContext } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  createEventBus,
  DefaultResourceLoader,
  ExtensionRunner,
  SessionManager,
  SettingsManager,
  type AgentToolResult,
  type BeforeAgentStartEvent,
  type Extension,
  type ExtensionAPI,
  type EventBusController,
  type ExtensionCommandContext,
  type ExtensionToolContext,
  type ModelRegistry,
  type SessionBeforeCompactEvent,
  type SessionCompactEvent,
  type SessionMessageEntry,
  type SessionShutdownEvent,
} from "@earendil-works/pi-coding-agent";

import goalExtension from "../../src/index.ts";
import { reconstructGoal } from "../../src/state.ts";
import { isQueuedGoalContextCarrier, type QueuedGoalContextCarrier } from "./context-messages.ts";
import { isRecord } from "../../src/validation.ts";
import { CUSTOM_ENTRY_TYPE, goalCustomEntrySchema } from "../../src/types.ts";
import { createTestModelRegistry, testModel, testUi } from "./sdk-fixture.ts";

export function userBeforeAgentStartEvent(
  prompt: string,
  systemPrompt = "",
): BeforeAgentStartEvent & { messageType: "user" } {
  const systemPromptOptions = {
    cwd: tmpdir(),
    selectedTools: [],
    hiddenTools: [],
    toolSnippets: {},
    toolGuidelines: {},
    promptGuidelines: [],
    appendSystemPrompt: "",
    sections: {},
    contextFiles: [],
    skills: [],
  };
  return {
    type: "before_agent_start",
    messageType: "user",
    prompt,
    systemPrompt,
    systemPromptOptions,
  } satisfies BeforeAgentStartEvent & { messageType: "user" };
}

export interface SentMessage {
  message: Parameters<ExtensionAPI["sendMessage"]>[0];
  options: Parameters<ExtensionAPI["sendMessage"]>[1];
}

interface CompactionEventOptions {
  reason?: SessionCompactEvent["reason"];
  willRetry?: boolean;
  summary?: string;
  tokensBefore?: number;
}

export function sessionBeforeCompactEvent(
  options: CompactionEventOptions = {},
): SessionBeforeCompactEvent {
  return {
    type: "session_before_compact",
    preparation: {
      messagesToSummarize: [],
      turnPrefixMessages: [],
      firstKeptEntryId: "entry-1",
      isSplitTurn: false,
      tokensBefore: options.tokensBefore ?? 100,
      fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      settings: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 },
    },
    branchEntries: [],
    reason: options.reason ?? "manual",
    willRetry: options.willRetry ?? false,
    signal: new AbortController().signal,
  };
}

export function sessionCompactEvent(options: CompactionEventOptions = {}): SessionCompactEvent {
  const summary = options.summary ?? "compact summary";
  const tokensBefore = options.tokensBefore ?? 100;
  return {
    type: "session_compact",
    compactionEntry: {
      type: "compaction",
      id: "compaction-entry",
      parentId: null,
      timestamp: new Date(0).toISOString(),
      summary,
      firstKeptEntryId: "entry-1",
      tokensBefore,
    },
    fromExtension: false,
    reason: options.reason ?? "manual",
    willRetry: options.willRetry ?? false,
  };
}

export function sessionShutdownEvent(
  reason: SessionShutdownEvent["reason"] = "quit",
): SessionShutdownEvent {
  return { type: "session_shutdown", reason };
}

interface HarnessOptions {
  theme?: ExtensionCommandContext["ui"]["theme"];
  idle?: boolean;
  pendingMessages?: boolean;
  contextWindow?: number;
}

type HarnessContext = ExtensionCommandContext &
  ExtensionToolContext & {
    runInBackground: (customType: string, work: unknown) => never;
  };

export async function createRuntimeHarness(options: HarnessOptions = {}): Promise<RuntimeHarness> {
  const test = getTestContext();
  assert.ok(test && "after" in test, "Create a runtime harness inside a test.");
  const teardown = new AsyncDisposableStack();
  test.after(() => teardown.disposeAsync());
  const { path: cwd } = teardown.use(await mkdtempDisposable(join(tmpdir(), "pi-goal-harness-")));
  const eventBus = createEventBus();
  teardown.defer(() => eventBus.clear());
  const modelRegistry = await createTestModelRegistry(teardown);
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: join(cwd, "agent"),
    settingsManager: SettingsManager.inMemory(),
    eventBus,
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noPromptTemplates: true,
    noContextFiles: true,
    extensionFactories: [goalExtension],
  });
  await loader.reload();
  const harness = new RuntimeHarness(loader, eventBus, cwd, modelRegistry, options);
  teardown.defer(() => harness.shutdown("quit"));
  return harness;
}

export class RuntimeHarness {
  readonly entries: ReturnType<ExtensionCommandContext["sessionManager"]["getBranch"]> = [];
  readonly sentMessages: SentMessage[] = [];
  readonly footerStatuses: Array<string | undefined> = [];
  readonly ui: ExtensionCommandContext["ui"];
  readonly context: HarnessContext;
  private readonly loader: DefaultResourceLoader;
  private readonly eventBus: EventBusController;
  private extension: Extension;
  private shutdownEmitted = false;
  private entryIndex = 0;
  private readonly runtime: {
    abortCount: number;
    idle: boolean;
    pendingMessages: boolean;
  };

  constructor(
    loader: DefaultResourceLoader,
    eventBus: EventBusController,
    cwd: string,
    modelRegistry: ModelRegistry,
    options: HarnessOptions,
  ) {
    this.eventBus = eventBus;
    this.loader = loader;
    this.extension = this.loadedExtension();
    this.runtime = {
      abortCount: 0,
      idle: options.idle ?? true,
      pendingMessages: options.pendingMessages ?? false,
    };
    const sessionManager = SessionManager.inMemory(cwd);
    sessionManager.getBranch = () => this.entries;
    sessionManager.getEntries = () => this.entries;
    sessionManager.buildContextEntries = () => this.entries;
    this.bindActions();
    const runner = new ExtensionRunner(
      [this.extension],
      loader.getExtensions().runtime,
      cwd,
      sessionManager,
      modelRegistry,
    );
    this.ui = {
      ...testUi(),
      ...(options.theme ? { theme: options.theme } : {}),
      setStatus: (_key, status) => {
        this.footerStatuses.push(status);
      },
    };
    const native = runner.createCommandContext();
    this.context = {
      ...native,
      runInBackground: () => {
        throw new Error("Background work is not available in this harness.");
      },
      tools: [],
      executeTool: () => {
        throw new Error("ctx.executeTool is not implemented in this test harness.");
      },
      abort: () => {
        this.runtime.abortCount += 1;
      },
      compact: () => {
        throw new Error("ctx.compact is not used by pi-codex-goal.");
      },
      getContextUsage: () => undefined,
      getSystemPrompt: () => "",
      getSystemPromptOptions: () => ({ cwd }),
      hasPendingMessages: () => this.runtime.pendingMessages,
      isIdle: () => this.runtime.idle,
      isProjectTrusted: () => true,
      hasUI: true,
      mode: "tui",
      model: options.contextWindow === undefined ? undefined : testModel(options.contextWindow),
      ui: this.ui,
    };
  }

  private loadedExtension(): Extension {
    const loaded = this.loader.getExtensions();
    assert.deepEqual(loaded.errors, []);
    assert.equal(loaded.extensions.length, 1);
    const [extension] = loaded.extensions;
    assert.ok(extension);
    return extension;
  }

  private bindActions(): void {
    const runtime = this.loader.getExtensions().runtime;
    runtime.appendEntry = (customType, data) => {
      this.entries.push({
        type: "custom",
        id: `entry-${++this.entryIndex}`,
        parentId: null,
        timestamp: new Date(0).toISOString(),
        customType,
        data,
      });
    };
    runtime.sendMessage = (message, options) => {
      this.sentMessages.push({ message, options });
    };
    runtime.sendUserMessage = () => {
      throw new Error("pi.sendUserMessage is not used by pi-codex-goal.");
    };
    runtime.getThinkingLevel = () => "medium";
  }

  async shutdown(reason: "reload" | "quit"): Promise<void> {
    if (!this.shutdownEmitted) {
      await this.emit("session_shutdown", sessionShutdownEvent(reason));
    }
  }

  async reloadSession(reason: "startup" | "reload" | "resume" = "startup"): Promise<void> {
    await this.shutdown("reload");
    this.eventBus.clear();
    await this.loader.reload();
    this.extension = this.loadedExtension();
    this.bindActions();
    await this.emit("session_start", { type: "session_start", reason });
  }

  async runCommand(args: string): Promise<void> {
    const command = this.extension.commands.get("goal");
    assert.ok(command);
    await command.handler(args, this.context);
  }

  async emit(event: string, payload: object): Promise<unknown[]> {
    if (event === "session_shutdown") {
      this.shutdownEmitted = true;
    } else if (event === "session_start") {
      this.shutdownEmitted = false;
    }
    const results: unknown[] = [];
    for (const handler of this.extension.handlers.get(event) ?? []) {
      results.push(await handler(payload, this.context));
    }
    return results;
  }

  async runTool(
    name: string,
    params: Record<string, unknown>,
    toolCallId = "tool-call",
  ): Promise<AgentToolResult<unknown>> {
    const tool = this.extension.tools.get(name);
    assert.ok(tool, `Expected tool ${name} to be registered.`);
    return tool.definition.execute(
      toolCallId,
      params,
      this.context.signal,
      undefined,
      this.context,
    );
  }

  appendMessage(message: SessionMessageEntry["message"]): void {
    this.entries.push({
      type: "message",
      id: `entry-${++this.entryIndex}`,
      parentId: null,
      timestamp: new Date(0).toISOString(),
      message,
    });
  }

  clearSentMessages(): void {
    this.sentMessages.length = 0;
  }
  replaceBranch(entries: readonly (typeof this.entries)[number][]): void {
    this.entries.splice(0, this.entries.length, ...entries);
  }

  setIdle(idle: boolean): void {
    this.runtime.idle = idle;
  }
  setPendingMessages(pendingMessages: boolean): void {
    this.runtime.pendingMessages = pendingMessages;
  }
  setContextWindow(contextWindow: number): void {
    this.context.model = testModel(contextWindow);
  }
  get abortCount(): number {
    return this.runtime.abortCount;
  }
  snapshot(): ReturnType<typeof reconstructGoal> {
    return reconstructGoal(this.entries);
  }
}

interface TestAssistantUsage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
}

export function countGoalSetEntries(
  entries: ReturnType<ExtensionCommandContext["sessionManager"]["getBranch"]>,
  goalId?: string,
): number {
  return entries.filter((entry) => {
    return (
      entry.type === "custom" &&
      entry.customType === CUSTOM_ENTRY_TYPE &&
      Value.Check(goalCustomEntrySchema, entry.data) &&
      entry.data.kind === "set" &&
      (goalId === undefined || entry.data.goal.goalId === goalId)
    );
  }).length;
}

export function countGoalUsageEntries(
  entries: ReturnType<ExtensionCommandContext["sessionManager"]["getBranch"]>,
  goalId?: string,
): number {
  return entries.filter((entry) => {
    return (
      entry.type === "custom" &&
      entry.customType === CUSTOM_ENTRY_TYPE &&
      Value.Check(goalCustomEntrySchema, entry.data) &&
      entry.data.kind === "usage" &&
      (goalId === undefined || entry.data.goalId === goalId)
    );
  }).length;
}

export async function emitToolExecutionEnd(harness: RuntimeHarness): Promise<void> {
  await harness.emit("tool_execution_end", {
    type: "tool_execution_end",
    toolCallId: "tool-call",
    toolName: "bash",
    args: {},
    result: {},
    isError: false,
  });
}

export function queuedCustomMessage(sent: SentMessage, timestamp = 1): QueuedGoalContextCarrier {
  return {
    role: "custom",
    customType: sent.message.customType,
    content: sent.message.content,
    display: sent.message.display,
    details: sent.message.details,
    timestamp,
  };
}

export async function deliverQueuedMessage(
  harness: RuntimeHarness,
  sent: SentMessage,
): Promise<QueuedGoalContextCarrier> {
  const message = queuedCustomMessage(sent);
  await deliverContextMessage(harness, message);
  return message;
}

async function deliverContextMessage(
  harness: RuntimeHarness,
  message: QueuedGoalContextCarrier,
): Promise<void> {
  await harness.emit("message_start", { type: "message_start", message });
  await emitMessageEnd(harness, message);
}

export function goalCustomContextMessage(options: {
  content: string;
  details: Record<string, unknown>;
  display?: boolean;
  timestamp: number;
}): QueuedGoalContextCarrier {
  return {
    role: "custom",
    customType: CUSTOM_ENTRY_TYPE,
    content: options.content,
    display: options.display ?? false,
    details: options.details,
    timestamp: options.timestamp,
  };
}

type ProviderContextHandlerResult = { messages: QueuedGoalContextCarrier[] } | undefined;

function parseProviderContextHandlerResult(result: unknown): ProviderContextHandlerResult {
  if (result === undefined) {
    return undefined;
  }

  assert.ok(isRecord(result), "Expected provider context handler result object.");
  const messages = result["messages"];
  assert.ok(
    Array.isArray(messages) && messages.every(isQueuedGoalContextCarrier),
    "Expected provider context handler messages with roles and timestamps.",
  );
  return { messages };
}

export function goalUserContextMessage(text: string, timestamp = 1): QueuedGoalContextCarrier {
  const content = [{ type: "text", text }];
  return {
    role: "user",
    content,
    timestamp,
  };
}

export async function emitProviderContext(
  harness: RuntimeHarness,
  messages: QueuedGoalContextCarrier[],
): Promise<ProviderContextHandlerResult[]> {
  const results = await harness.emit("context", { type: "context", messages });
  return results.map(parseProviderContextHandlerResult);
}

export async function emitQueuedTurnThroughContext(
  harness: RuntimeHarness,
  messages: QueuedGoalContextCarrier[],
  turnIndex = 0,
): Promise<ProviderContextHandlerResult[]> {
  await harness.emit("turn_start", { type: "turn_start", turnIndex, timestamp: turnIndex + 1 });
  for (const message of messages) {
    await deliverContextMessage(harness, message);
  }
  return emitProviderContext(harness, messages);
}

/** Emits `message_end` and, like Pi, replaces the delivered message in place with any handler replacement. */
export async function emitMessageEnd(
  harness: RuntimeHarness,
  message: QueuedGoalContextCarrier,
): Promise<void> {
  const results = await harness.emit("message_end", { type: "message_end", message });
  for (const result of results) {
    if (result === undefined) {
      continue;
    }
    assert.ok(
      isRecord(result) && "message" in result,
      "Expected a message_end replacement result.",
    );
    const replacement = result["message"];
    assert.ok(isRecord(replacement), "Expected a replacement message.");
    for (const key of Object.keys(message)) {
      Reflect.deleteProperty(message, key);
    }
    Object.assign(message, replacement);
  }
}

export function assistantMessage(
  stopReason: "stop" | "aborted" | "length" | "toolUse" | "error",
  usage: TestAssistantUsage,
  errorMessage?: string,
): AssistantMessage {
  const cacheRead = usage.cacheRead ?? 0;
  const cacheWrite = usage.cacheWrite ?? 0;

  return {
    role: "assistant",
    content: [],
    api: "test",
    provider: "test",
    model: "test",
    usage: {
      input: usage.input,
      output: usage.output,
      cacheRead,
      cacheWrite,
      totalTokens: usage.totalTokens ?? usage.input + usage.output + cacheRead + cacheWrite,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    },
    stopReason,
    ...(stopReason === "error" ? { errorMessage: errorMessage ?? "provider error" } : {}),
    timestamp: 1,
  };
}

export async function emitHostSessionCompact(
  harness: RuntimeHarness,
  options: CompactionEventOptions = {},
): Promise<void> {
  const eventOptions: CompactionEventOptions = { reason: "overflow", ...options };
  await harness.emit("session_before_compact", sessionBeforeCompactEvent(eventOptions));
  await harness.emit("session_compact", sessionCompactEvent(eventOptions));
}

export async function emitSilentContextOverflow(
  harness: RuntimeHarness,
  turnIndex: number,
  message: AssistantMessage,
): Promise<void> {
  await emitAssistantTurn(harness, turnIndex, message);
}

export async function emitPersistentAssistantError(
  harness: RuntimeHarness,
  turnIndex: number,
  errorMessage: string,
): Promise<void> {
  await emitAssistantTurn(
    harness,
    turnIndex,
    assistantMessage("error", { input: 1, output: 1 }, errorMessage),
  );
}

async function emitAssistantTurn(
  harness: RuntimeHarness,
  turnIndex: number,
  message: AssistantMessage,
): Promise<void> {
  await harness.emit("turn_start", { type: "turn_start", turnIndex, timestamp: turnIndex + 1 });
  // Pi journals the final assistant message before the turn_end handler runs.
  harness.appendMessage(message);
  await harness.emit("turn_end", {
    type: "turn_end",
    turnIndex,
    message,
    toolResults: [],
  });
  await harness.emit("agent_end", {
    type: "agent_end",
    messages: [message],
  });
}

export function assertContinuationQueued(harness: RuntimeHarness, goalId?: string): SentMessage {
  let expectedGoalId = goalId;
  if (expectedGoalId === undefined) {
    const goal = harness.snapshot().goal;
    assert.equal(goal?.status, "active");
    expectedGoalId = goal.goalId;
  }
  assert.equal(harness.sentMessages.length, 1);
  const [sent] = harness.sentMessages;
  assert.ok(sent);
  assert.equal(sent.message.customType, CUSTOM_ENTRY_TYPE);
  assert.partialDeepStrictEqual(sent.message.details, {
    kind: "continuation",
    goalId: expectedGoalId,
  });
  return sent;
}
