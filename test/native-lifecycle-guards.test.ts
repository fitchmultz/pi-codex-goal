import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { isRecord } from "../src/validation.ts";
import {
  complete,
  fixture,
  resumeAndComplete,
  streamAssistantMessage,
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
      return streamAssistantMessage(message);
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
  "native direct and nested repeated call IDs account each response once across deferred boundary drafts",
  async (t) => {
    let ended = 0;
    const h = await fixture(t, {
      extraFactories: [
        (pi) => {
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
      ],
    });
    const reusedToolCall = (
      route: "direct" | "nested",
      name: "get_goal" | "update_goal",
      input: number,
      output: number,
    ) => {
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
      reusedToolCall("direct", "get_goal", 10, 2),
      reusedToolCall("nested", "get_goal", 20, 3),
      reusedToolCall("nested", "update_goal", 30, 4),
      fauxAssistantMessage("Goal complete; this receipt is not goal work."),
    ];
    let requests = 0;
    h.session.agent.streamFunction = () => {
      const message = responses[requests++];
      assert.ok(message, "no duplicate goal continuation after completion");
      return streamAssistantMessage(message);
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
      "12 + 23 + 34 tokens across direct and nested calls, not completion receipt",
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
    assert.partialDeepStrictEqual(receipt.message.nestedCalls, {
      complete: true,
      calls: [
        { id: "reused/call/1", name: "update_goal", status: "ok" },
        { id: "reused/call/2", name: "update_goal", status: "ok" },
      ],
    });
  },
);
