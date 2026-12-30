import assert from "node:assert/strict";
import { join } from "node:path";
import { test as nodeTest } from "node:test";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  type SessionManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import goalExtension from "../src/index.ts";
import { compactContinuationPrompt, continuationPrompt, escapeXmlText } from "../src/prompts.ts";
import { reconstructGoal, reconstructHostOverflowCapNeedsUserReset } from "../src/state.ts";
import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import { isRecord } from "../src/validation.ts";
import {
  complete,
  fixture,
  forkSnapshot,
  resumeAndComplete,
  waitForGoalCompletion,
} from "./support/native-fixture.ts";

nodeTest(
  "native automatic status-only continuation pauses and genuine input remains runnable",
  async (t) => {
    const h = await fixture(t);
    h.faux.setResponses([
      fauxAssistantMessage("Work advanced."),
      fauxAssistantMessage(fauxToolCall("get_goal", {}), { stopReason: "toolUse" }),
      fauxAssistantMessage("Only inspected status."),
    ]);
    await h.session.prompt("Advance the work.");
    await h.session.waitForIdle();
    assert.equal(h.goal()?.status, "paused");
    assert.equal(h.faux.state.callCount, 3);
    const saved = h.goal();
    h.faux.setResponses([fauxAssistantMessage("Ordinary user input answered.")]);
    await h.session.prompt("Answer an unrelated user question.");
    await h.session.waitForIdle();
    assert.equal(h.faux.state.callCount, 4);
    assert.deepEqual(h.goal(), saved);
  },
);

nodeTest(
  "native budget notification can start an idle run without reactivating the goal",
  async (t) => {
    const h = await fixture(t);
    await h.session.setModel({ ...h.faux.getModel(), contextWindow: 1_000_000 });
    const runner = h.session.extensionRunner;
    const create = runner.getToolDefinition("create_goal");
    assert.ok(create);
    await create.execute(
      "budget",
      { objective: "Limited work", token_budget: 500_000, replace_existing: true },
      undefined,
      undefined,
      runner.createToolContext("budget", runner.createContext().signal),
    );
    const response = fauxAssistantMessage("Budget consumed.");
    response.usage = { ...response.usage, input: 500_000, output: 1, totalTokens: 500_001 };
    const responses = [
      response,
      ...["Wrapping up.", "Still limited.", "Ordinary user input still works."].map((text) =>
        fauxAssistantMessage(text),
      ),
    ];
    let requests = 0;
    h.session.agent.streamFunction = () => {
      const message = responses[requests++];
      assert.ok(message, "budget-limited goals must not schedule another continuation");
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: "done", reason: "stop", message });
        stream.end();
      });
      return stream;
    };
    await h.session.prompt("Do the limited work.");
    await h.session.waitForIdle();
    assert.equal(h.goal()?.status, "budgetLimited");
    assert.equal(requests, 2, "the native budget warning runs once after the work response");
    const notification = h.session.messages.find(
      (message) =>
        message.role === "custom" &&
        (isRecord(message.details) ? message.details["kind"] : undefined) === "budget_limit",
    );
    assert.ok(notification?.role === "custom");
    const saved = h.goal();
    await h.session.sendCustomMessage(notification, { triggerTurn: true });
    await h.session.waitForIdle();
    assert.deepEqual(
      h.goal(),
      saved,
      "idle budget notification is not new goal work or user command input",
    );
    assert.equal(requests, 3);
    await h.session.prompt("Answer an unrelated user question.");
    await h.session.waitForIdle();
    assert.deepEqual(h.goal(), saved);
    assert.equal(requests, 4);
  },
);

nodeTest(
  "real compact-and-retry settles only after the active goal continuation completes",
  async (t) => {
    const h = await fixture(t, true);
    const settled: string[] = [];
    h.session.subscribe((event) => {
      if (event.type === "agent_settled") {
        settled.push(h.goal()?.status ?? "none");
      }
    });
    h.faux.setResponses([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "prompt is too long: 300000 tokens > 100000 maximum",
      }),
      fauxAssistantMessage("Recovered work; continuation still required."),
      complete(),
      fauxAssistantMessage("Goal complete."),
    ]);
    await h.session.prompt("Perform the goal work.");
    await h.session.waitForIdle();
    assert.equal(h.goal()?.status, "complete");
    assert.equal(
      h.faux.state.callCount,
      4,
      "one failed attempt, native retry, goal continuation, and tool receipt response; no summary request",
    );
    assert.deepEqual(settled, ["complete"]);
    const entries = h.session.sessionManager.getEntries();
    assert.equal(entries.filter((entry) => entry.type === "compaction").length, 1);
    assert.equal(
      entries.filter(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "toolResult" &&
          entry.message.toolName === "update_goal",
      ).length,
      1,
    );
  },
);

nodeTest(
  "successful stop overflow compaction without a host retry automatically continues exactly once",
  async (t) => {
    const h = await fixture(t, true);
    const events: Array<{ type: string; reason?: string; willRetry?: boolean }> = [];
    h.session.subscribe((event) => {
      if (
        event.type === "agent_start" ||
        event.type === "agent_end" ||
        event.type === "agent_settled" ||
        event.type === "compaction_end"
      ) {
        events.push({
          type: event.type,
          ...("reason" in event ? { reason: event.reason } : {}),
          ...("willRetry" in event ? { willRetry: event.willRetry } : {}),
        });
      }
    });
    const responses = [
      fauxAssistantMessage("Work finished for this turn, but the goal remains unfinished."),
      complete(),
      fauxAssistantMessage("Goal complete."),
    ];
    let requests = 0;
    // Silent-overflow providers can report more input than Pi estimated before admission.
    h.session.agent.streamFunction = (model) => {
      const response = responses[requests++];
      assert.ok(response, "no duplicate continuation request");
      const input = requests === 1 ? 110_000 : 100;
      const message = {
        ...response,
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
        usage: { ...response.usage, input, totalTokens: input },
      };
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: "start", partial: message });
        stream.push({
          type: "done",
          reason: message.stopReason === "toolUse" ? "toolUse" : "stop",
          message,
        });
        stream.end();
      });
      return stream;
    };
    await h.session.prompt("Perform the goal work.");
    await waitForGoalCompletion(h);
    assert.equal(
      requests,
      3,
      "one successful stop, one automatic goal continuation and its tool receipt; no retry or duplicate",
    );
    assert.partialDeepStrictEqual(
      events.find((event) => event.type === "compaction_end"),
      { reason: "overflow", willRetry: false },
    );
    const starts = events.filter((event) => event.type === "agent_start").length;
    assert.equal(
      starts,
      events.filter((event) => event.type === "agent_end").length,
      "no synthetic missing-agent_end sequence",
    );
    assert.equal(
      h.session.sessionManager.getEntries().filter((entry) => entry.type === "compaction").length,
      1,
    );
  },
);

nodeTest(
  "headless cancellation persists a paused goal through native reload and explicit resume",
  async (t) => {
    const h = await fixture(t);
    h.faux.setResponses([
      fauxAssistantMessage("", { stopReason: "aborted", errorMessage: "Fixture cancellation" }),
    ]);
    await h.session.prompt("Start then cancel.");
    assert.equal(h.goal()?.status, "paused");
    const saved = h.goal();
    await h.session.reload();
    assert.equal(h.session.extensionRunner.createContext().hasUI, false);
    assert.deepEqual(h.goal(), saved);
    assert.equal(
      h.faux.state.callCount,
      1,
      "reload must not silently reactivate a paused headless goal",
    );
    await h.session.prompt("/goal Unapproved replacement");
    assert.deepEqual(
      h.goal(),
      saved,
      "without a confirmation UI replacement is refused, not reported as performed",
    );
    assert.equal(h.faux.state.callCount, 1);
    h.faux.setResponses([complete(), fauxAssistantMessage("Resumed goal complete.")]);
    await resumeAndComplete(h);
    assert.equal(h.goal()?.status, "complete");
    assert.equal(h.goal()?.goalId, saved?.goalId);
    assert.equal(h.faux.state.callCount, 3);
  },
);

nodeTest(
  "native exhausted overflow pauses automation and only genuine user input grants another recovery",
  async (t) => {
    const h = await fixture(t, true);
    const overflow = () =>
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "prompt is too long: 300000 tokens > 100000 maximum",
      });
    h.faux.setResponses([overflow(), overflow()]);
    await h.session.prompt("Reach the native overflow retry cap.");
    await h.session.waitForIdle();
    assert.equal(h.goal()?.status, "paused");
    assert.equal(h.faux.state.callCount, 2);
    assert.equal(
      h.session.sessionManager.getEntries().filter((e) => e.type === "compaction").length,
      1,
    );
    await h.session.prompt("/goal resume");
    assert.equal(h.goal()?.status, "paused");
    await h.session.prompt("/goal clear");
    await h.session.prompt("/goal Verify replacement without impersonating user input");
    assert.equal(h.goal()?.status, "paused");
    await h.session.reload();
    await h.session.prompt("/goal resume");
    await h.session.waitForIdle();
    assert.equal(
      h.faux.state.callCount,
      2,
      "commands and reload must not manufacture native recovery",
    );
    h.faux.setResponses([overflow(), fauxAssistantMessage("Real user recovery succeeded.")]);
    await h.session.prompt("I reduced the context; retry this genuine user request.");
    await h.session.waitForIdle();
    assert.equal(h.faux.state.callCount, 4);
    assert.equal(
      h.session.sessionManager.getEntries().filter((e) => e.type === "compaction").length,
      2,
      "the genuine user gets a fresh native compact-and-retry",
    );
    h.faux.setResponses([complete(), fauxAssistantMessage("Replacement verified.")]);
    await resumeAndComplete(h);
    assert.equal(h.faux.state.callCount, 6);
    assert.equal(
      h.session.sessionManager
        .getEntries()
        .filter((e) => e.type === "message" && e.message.role === "user").length,
      2,
      "automated commands never become native user input",
    );
  },
);

for (const route of ["startup", "resume", "tree", "paused resume"] as const) {
  nodeTest(
    `native ${route} restores unfinished overflow recovery as a truthful pause, not an active stall`,
    async (t) => {
      let snapshot: SessionManager | undefined;
      const h = await fixture(t, true, [
        (pi) => {
          if (route !== "tree" && route !== "paused resume") {
            pi.on("session_compact", (_event, ctx) => {
              snapshot = forkSnapshot(ctx.sessionManager, ctx.cwd, "interrupted-recovery");
            });
          }
        },
      ]);
      const overflow = () =>
        fauxAssistantMessage("", {
          stopReason: "error",
          errorMessage: "prompt is too long: 300000 tokens > 100000 maximum",
        });
      h.faux.setResponses([
        overflow(),
        ...(route === "paused resume"
          ? [overflow()]
          : [
              fauxAssistantMessage(
                fauxToolCall("update_goal", {
                  status: "waiting",
                  reason: "Explorer recovery-check will deliver its report",
                }),
                { stopReason: "toolUse" },
              ),
              fauxAssistantMessage("Waiting for explorer recovery-check."),
            ]),
      ]);
      await h.session.prompt("Recover native overflow, then wait for the explorer.");
      await h.session.waitForIdle();
      const persistedGoal = h.goal();
      assert.ok(persistedGoal);
      assert.equal(persistedGoal.status, route === "paused resume" ? "paused" : "waiting");
      if (route === "paused resume") {
        snapshot = forkSnapshot(
          h.session.sessionManager,
          h.session.sessionManager.getCwd(),
          "paused-recovery",
        );
      }
      const goalId = persistedGoal.goalId;
      const calls = h.faux.state.callCount;
      const statuses: string[] = [];
      let confirms = 0;
      const ui = {
        ...h.session.extensionRunner.getUIContext(),
        setStatus(_key: string, text: string | undefined) {
          if (text !== undefined && text.length > 0) {
            statuses.push(text);
          }
        },
        async confirm() {
          confirms++;
          return true;
        },
      };
      let restored = h.session;
      try {
        if (route === "tree") {
          const compact = h.session.sessionManager
            .getEntries()
            .find((entry) => entry.type === "compaction");
          assert.ok(compact);
          const branch = h.session.sessionManager.getBranch(compact.id);
          assert.equal(reconstructGoal(branch).goal?.status, "active");
          assert.equal(reconstructHostOverflowCapNeedsUserReset(branch), true);
          restored.extensionRunner.setUIContext(ui, "tui");
          const result = await restored.navigateTree(compact.id, { summarize: false });
          assert.equal(result.cancelled, false);
        } else {
          assert.ok(snapshot, "restore actual native compaction-time or exhausted-cap persistence");
          assert.equal(
            reconstructGoal(snapshot.getBranch()).goal?.status,
            route === "paused resume" ? "paused" : "active",
          );
          assert.equal(reconstructHostOverflowCapNeedsUserReset(snapshot.getBranch()), true);
          const cwd = snapshot.getCwd(),
            agentDir = join(cwd, "restored-agent");
          const loader = new DefaultResourceLoader({
            cwd,
            agentDir,
            settingsManager: h.session.settingsManager,
            noExtensions: true,
            noSkills: true,
            noThemes: true,
            noPromptTemplates: true,
            noContextFiles: true,
            extensionFactories: [
              goalExtension,
              (pi) => {
                pi.registerProvider(h.faux.provider);
              },
            ],
          });
          await loader.reload();
          assert.deepEqual(loader.getExtensions().errors, []);
          ({ session: restored } = await createAgentSession({
            cwd,
            agentDir,
            resourceLoader: loader,
            modelRuntime: h.session.modelRuntime,
            model: h.faux.getModel(),
            settingsManager: h.session.settingsManager,
            sessionManager: snapshot,
            noTools: "builtin",
            sessionStartEvent: {
              type: "session_start",
              reason: route === "startup" ? "startup" : "resume",
            },
          }));
          await restored.bindExtensions({
            mode: "tui",
            uiContext: ui,
            onError(error) {
              throw new Error(error.error);
            },
          });
        }
        const goal = reconstructGoal(restored.sessionManager.getBranch()).goal;
        assert.equal(goal?.goalId, goalId);
        assert.equal(goal.status, "paused");
        assert.match(statuses.at(-1) ?? "", /genuine user message.*\/goal resume/);
        assert.equal(
          confirms,
          0,
          "a restored recovery pause must not immediately offer automatic resumption",
        );
        await restored.prompt("/goal resume");
        assert.equal(reconstructGoal(restored.sessionManager.getBranch()).goal?.status, "paused");
        assert.equal(
          h.faux.state.callCount,
          calls,
          "restoration and resume cannot impersonate a genuine user reset",
        );
      } finally {
        if (restored !== h.session) {
          await restored.abort();
          await restored.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
          restored.dispose();
        }
      }
    },
  );
}

for (const route of ["direct", "nested"] as const) {
  nodeTest(
    `native ${route} repeated call IDs account the current response once across deferred boundary drafts`,
    async (t) => {
      let ended = 0;
      const h = await fixture(t, false, [
        (pi) => {
          if (route === "nested") {
            pi.registerTool({
              name: "goal_wrapper",
              label: "Goal wrapper",
              description: "Run goal tools through native nesting",
              parameters: Type.Object({ name: Type.String() }),
              async execute(_id, params, _signal, _onUpdate, ctx) {
                const args = params.name === "update_goal" ? { status: "complete" } : {};
                const first = await ctx.executeTool(params.name, args);
                const second = await ctx.executeTool(params.name, args);
                assert.equal(first.isError, false);
                assert.equal(second.isError, false);
                return second.result;
              },
            });
          }
          pi.on("message_end", (event, ctx) => {
            if (event.message.role !== "assistant") {
              return;
            }
            const assistants = ctx.sessionManager
              .getBranch()
              .filter((entry) => entry.type === "message" && entry.message.role === "assistant");
            assert.equal(
              assistants.length,
              ended++,
              "message_end precedes appending the current response",
            );
          });
          pi.on("turn_end", (event, ctx) => {
            const drafts = ctx.sessionManager
              .getBranch()
              .filter((entry) => entry.type === "custom" && entry.customType === "native-draft");
            assert.equal(
              drafts.length,
              event.turnIndex,
              "boundary drafts commit only after handlers return",
            );
            return {
              entries: [
                ...event.entries,
                { type: "custom", customType: "native-draft", data: { turn: event.turnIndex } },
              ],
            };
          });
        },
      ]);
      const response = (name: string, input: number, output: number) => {
        const args = name === "update_goal" ? { status: "complete" } : {};
        const message = fauxAssistantMessage(
          fauxToolCall(
            route === "nested" ? "goal_wrapper" : name,
            route === "nested" ? { name } : args,
          ),
          { stopReason: "toolUse" },
        );
        const call = message.content.find((part) => part.type === "toolCall");
        assert.ok(call);
        call.id = "reused/call";
        message.usage = { ...message.usage, input, output, totalTokens: input + output };
        return message;
      };
      const responses = [
        response("get_goal", 10, 2),
        response("get_goal", 20, 3),
        response("update_goal", 30, 4),
        fauxAssistantMessage("Goal complete; this receipt is not goal work."),
      ];
      let requests = 0;
      h.session.agent.streamFunction = () => {
        const message = responses[requests++];
        assert.ok(message, "no duplicate goal continuation after completion");
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          stream.push({
            type: "done",
            reason: message.stopReason === "toolUse" ? "toolUse" : "stop",
            message,
          });
          stream.end();
        });
        return stream;
      };
      const settled: string[] = [];
      h.session.subscribe((event) => {
        if (event.type === "agent_settled") {
          settled.push(h.goal()?.status ?? "none");
        }
      });
      await h.session.prompt("Complete the goal with repeated provider call IDs.");
      await h.session.waitForIdle();
      assert.equal(h.goal()?.status, "complete");
      assert.equal(
        h.goal()?.usage.tokensUsed,
        69,
        "12 + 23 + 34 tokens, not old call IDs or completion receipt",
      );
      assert.deepEqual(settled, ["complete"]);
      assert.equal(requests, 4);
      const entries = h.session.sessionManager.getEntries();
      assert.equal(
        entries.filter((entry) => entry.type === "custom" && entry.customType === "native-draft")
          .length,
        4,
      );
      const receipt = entries.findLast(
        (entry) => entry.type === "message" && entry.message.role === "toolResult",
      );
      assert.ok(receipt?.type === "message" && receipt.message.role === "toolResult");
      assert.partialDeepStrictEqual(receipt.message.details, {
        goal: { status: "complete", tokensUsed: 69 },
      });
      if (route === "nested") {
        assert.partialDeepStrictEqual(receipt.message.nestedCalls, {
          complete: true,
          calls: [
            { id: "reused/call/1", name: "update_goal", status: "ok" },
            { id: "reused/call/2", name: "update_goal", status: "ok" },
          ],
        });
      }
    },
  );
}

for (const customCompactor of [false, true]) {
  nodeTest(
    `native ${customCompactor ? "custom" : "default"} compaction refreshes only the first normal custom continuation after resume`,
    async (t) => {
      const objective = "Preserve $$HOME, $&, $` and $' literally <&>.";
      const deliveries: Array<{ content: unknown; full: string; compact: string }> = [];
      const h = await fixture(
        t,
        false,
        [
          (pi) => {
            pi.on("message_end", (event, ctx) => {
              if (
                event.message.role !== "custom" ||
                event.message.customType !== CUSTOM_ENTRY_TYPE ||
                (isRecord(event.message.details) ? event.message.details["kind"] : undefined) !==
                  "continuation"
              ) {
                return;
              }
              const current = reconstructGoal(ctx.sessionManager.getBranch()).goal;
              assert.ok(current);
              deliveries.push({
                content: event.message.content,
                full: continuationPrompt(current),
                compact: compactContinuationPrompt(current),
              });
            });
          },
        ],
        customCompactor,
        false,
        objective,
      );
      await h.session.prompt("/goal pause");
      h.faux.setResponses([
        fauxAssistantMessage("Existing verified work."),
        ...(!customCompactor ? [fauxAssistantMessage("## Goal\nPreserve the verified work.")] : []),
        fauxAssistantMessage("Resumed work; the goal still needs verification."),
        fauxAssistantMessage("Full goal restored; perform the final verification next."),
        complete(),
        fauxAssistantMessage("Resumed goal complete."),
      ]);
      await h.session.prompt("Record existing verified work.");
      const saved = h.goal();
      assert.ok(saved);
      const callsBeforeCompaction = h.faux.state.callCount;
      await h.session.compact();
      assert.equal(h.faux.state.callCount, callsBeforeCompaction + (customCompactor ? 0 : 1));
      assert.deepEqual(h.goal(), saved, "compaction alone cannot reactivate a paused goal");
      await h.session.reload();
      assert.deepEqual(
        h.goal(),
        saved,
        "reload must retain the pending objective refresh without waking a paused goal",
      );
      const requests: unknown[][] = [];
      const nativeStream = h.session.agent.streamFunction;
      assert.equal(typeof nativeStream, "function");
      h.session.agent.streamFunction = (model, context, options) => {
        const messages: unknown = JSON.parse(JSON.stringify(context.messages));
        assert.ok(Array.isArray(messages));
        requests.push(messages);
        return nativeStream(model, context, options);
      };
      await resumeAndComplete(h);
      const resumed = h.session.sessionManager
        .getEntries()
        .findLast(
          (entry) =>
            entry.type === "custom_message" &&
            (isRecord(entry.details) ? entry.details["kind"] : undefined) === "command_resume",
        );
      assert.ok(resumed?.type === "custom_message");
      assert.equal(
        resumed.content,
        continuationPrompt({ ...saved, status: "active" }),
        "resume stays a public custom delivery with the saved objective",
      );
      assert.equal(
        deliveries.length,
        2,
        "two normal continuations; compaction adds no passive snapshot or extra scheduled work",
      );
      assert.equal(
        deliveries[0]?.content,
        deliveries[0]?.full,
        "custom continuation is finalized with the full current goal before its first request",
      );
      assert.equal(
        deliveries[1]?.content,
        deliveries[1]?.compact,
        "later automatic continuations return to the compact prompt",
      );
      assert.ok(String(deliveries[0]?.content).includes(escapeXmlText(saved.objective)));
      assert.ok(
        JSON.stringify(requests[1]?.at(-1)).includes(
          "Preserve $$HOME, $&amp;, $` and $' literally &lt;&amp;&gt;.",
        ),
        "the current provider delivery receives the saved replacement-token literals verbatim",
      );
      assert.equal(requests.length, 4, "resume, two continuations, and completion receipt");
      for (let index = 1; index < requests.length; index += 1) {
        const previous = requests[index - 1];
        const current = requests[index];
        assert.ok(previous && current);
        assert.deepEqual(
          current.slice(0, previous.length),
          previous,
          `post-compaction request ${index} preserves the cached prefix`,
        );
      }
      assert.equal(h.goal()?.goalId, saved.goalId);
    },
  );
}

nodeTest(
  "custom compactor can filter Goal controls through the existing event bus when it registers first",
  async (t) => {
    let controlsAtConsumer = -1;
    const h = await fixture(
      t,
      false,
      [
        (pi) => {
          pi.on("session_before_compact", (event) => {
            controlsAtConsumer = [
              ...event.preparation.messagesToSummarize,
              ...event.preparation.turnPrefixMessages,
            ].filter(
              (message) =>
                message.role === "custom" &&
                message.customType === CUSTOM_ENTRY_TYPE &&
                (isRecord(message.details) ? message.details["kind"] : undefined) ===
                  "continuation",
            ).length;
          });
        },
      ],
      true,
      true,
    );
    await h.session.prompt("/goal pause");
    const saved = h.goal();
    assert.ok(saved);
    for (let i = 0; i < 3; i++) {
      await h.session.sendCustomMessage(
        {
          customType: CUSTOM_ENTRY_TYPE,
          content: compactContinuationPrompt(saved),
          display: false,
          details: { kind: "continuation", goalId: saved.goalId },
        },
        { triggerTurn: false },
      );
    }
    h.faux.setResponses([fauxAssistantMessage("Verified work, not a scheduling command.")]);
    await h.session.prompt("Record substantive work.");
    await h.session.compact();
    assert.equal(
      controlsAtConsumer,
      0,
      "custom compactor requests the filter before consuming input",
    );
    assert.deepEqual(h.goal(), saved);
  },
);
