import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import {
  type AssistantMessage,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type ImageContent,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  type AgentSession,
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { GOAL_COMPACTION_INPUT_EVENT } from "../../src/goal-compaction.ts";
import goalExtension from "../../src/index.ts";
import { reconstructGoal } from "../../src/state.ts";
import type { ThreadGoal } from "../../src/types.ts";

export interface NativeFixture {
  session: AgentSession;
  faux: ReturnType<typeof fauxProvider>;
  goal: () => ThreadGoal | null;
}

export function deferSessionShutdown(teardown: AsyncDisposableStack, session: AgentSession): void {
  teardown.defer(() => session.dispose());
  teardown.defer(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  });
  teardown.defer(() => session.abort());
}

export async function fixture(
  t: TestContext,
  recover = false,
  extraFactories: ExtensionFactory[] = [],
  customCompactor = true,
  consumerFirst = false,
  objective = "Verify native lifecycle",
): Promise<NativeFixture> {
  const teardown = new AsyncDisposableStack();
  t.after(() => teardown.disposeAsync());
  const { path: root } = teardown.use(mkdtempDisposableSync(join(tmpdir(), "goal-native-")));
  const cwd = join(root, "project"),
    agentDir = join(root, "agent");
  mkdirSync(cwd);
  mkdirSync(agentDir);
  const faux = fauxProvider({
    models: [{ id: "lifecycle", contextWindow: 100_000, maxTokens: 1_000 }],
  });
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  teardown.defer(() => modelRuntime.dispose());
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: recover, keepRecentTokens: 1 },
    retry: { enabled: false },
  });
  const providerFactory: ExtensionFactory = (pi) => {
    pi.registerProvider(faux.provider);
    if (customCompactor) {
      pi.on("session_before_compact", (event, ctx) => {
        pi.events.emit(GOAL_COMPACTION_INPUT_EVENT, event.preparation);
        pi.appendEntry("goal-fixture-boundary", {});
        const leaf = ctx.sessionManager.getLeafId();
        assert.ok(leaf !== null && leaf.length > 0);
        return {
          compaction: {
            summary: "Continue the active goal",
            firstKeptEntryId: leaf,
            tokensBefore: event.preparation.tokensBefore,
          },
        };
      });
    }
  };
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noPromptTemplates: true,
    noContextFiles: true,
    extensionFactories: consumerFirst
      ? [providerFactory, ...extraFactories, goalExtension]
      : [goalExtension, providerFactory, ...extraFactories],
  });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    resourceLoader: loader,
    modelRuntime,
    model: faux.getModel(),
    settingsManager,
    sessionManager: SessionManager.create(cwd, join(root, "sessions")),
    noTools: "builtin",
  });
  deferSessionShutdown(teardown, session);
  await session.bindExtensions({
    mode: "print",
    onError(error) {
      throw new Error(error.error);
    },
  });
  const runner = session.extensionRunner;
  const create = runner.getToolDefinition("create_goal");
  assert.ok(create);
  await create.execute(
    "create",
    { objective },
    undefined,
    undefined,
    runner.createToolContext("create", runner.createContext().signal),
  );
  const goal = () => reconstructGoal(session.sessionManager.getBranch()).goal;
  return { session, faux, goal };
}

export const complete = (): AssistantMessage =>
  fauxAssistantMessage(fauxToolCall("update_goal", { status: "complete" }), {
    stopReason: "toolUse",
  });

export async function waitForGoalCompletion(h: NativeFixture): Promise<void> {
  // A scheduled continuation is not necessarily admitted when prompt() first returns.
  const deadline = Date.now() + 5_000;
  while (h.goal()?.status !== "complete") {
    assert.ok(Date.now() < deadline, "the goal must complete its scheduled native continuation");
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  await h.session.waitForIdle();
}

export async function resumeAndComplete(h: NativeFixture): Promise<void> {
  await h.session.prompt("/goal resume");
  await waitForGoalCompletion(h);
}

export function forkSnapshot(
  manager: Pick<SessionManager, "getSessionFile">,
  cwd: string,
  name: string,
): SessionManager {
  const file = manager.getSessionFile();
  assert.ok(file !== undefined && file.length > 0);
  return SessionManager.forkFrom(file, cwd, join(cwd, name));
}

export function oversizedImage(): ImageContent {
  const width = 3000,
    height = 8;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data]),
      size = Buffer.alloc(4),
      checksum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, checksum]);
  };
  const png = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((1 + width * 4) * height))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return { type: "image" as const, mimeType: "image/png", data: png.toString("base64") };
}
