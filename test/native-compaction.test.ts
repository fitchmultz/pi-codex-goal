import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import {
  fauxAssistantMessage,
  fauxToolCall,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { compactContinuationPrompt, continuationPrompt, escapeXmlText } from "../src/prompts.ts";
import { reconstructGoal, runtimeUsageEntry } from "../src/state.ts";
import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import { isRecord } from "../src/validation.ts";
import {
  complete,
  fixture,
  resumeAndComplete,
  waitForGoalCompletion,
} from "./support/native-fixture.ts";

for (const committed of [true, false]) {
  nodeTest(
    `native ${committed ? "committed" : "withdrawn"} turn-end compaction refreshes Goal only when committed`,
    async (t) => {
      const objective = "Ship the checked result <with evidence>.";
      const requests: string[] = [];
      let compactEvents = 0;
      let checkpoints = 0;
      const h = await fixture(t, {
        customCompactor: false,
        objective,
        extraFactories: [
          (pi) => {
            pi.registerTool({
              name: "checkpoint",
              label: "Checkpoint",
              description: "Request a context boundary",
              parameters: Type.Object({}),
              async execute() {
                return { content: [{ type: "text", text: "Checkpoint requested." }], details: {} };
              },
            });
            pi.on("turn_end", (event) => {
              if (!event.toolResults.some((result) => result.toolName === "checkpoint")) {
                return;
              }
              // Exercise both retain-none (null) and retained-tail (messageEntryId) boundaries.
              const firstKeptEntryId = checkpoints++ === 0 ? null : event.messageEntryId;
              return {
                entries: [
                  ...event.entries,
                  {
                    type: "compaction",
                    summary: "Continue checking the receipt.",
                    firstKeptEntryId,
                  },
                ],
              };
            });
            pi.on("session_compact", () => {
              compactEvents += 1;
            });
          },
          (pi) => {
            pi.on("turn_end", (event) => {
              if (!committed) {
                return { entries: event.entries.filter((entry) => entry.type !== "compaction") };
              }
              return;
            });
          },
        ],
      });
      const checkpoint = () =>
        fauxAssistantMessage(fauxToolCall("checkpoint", {}), { stopReason: "toolUse" });
      const capture =
        (reply: ReturnType<typeof fauxAssistantMessage>): FauxResponseFactory =>
        (context) => {
          const message = context.messages.at(-1);
          assert.equal(message?.role, "user");
          requests.push(JSON.stringify(message.content));
          return reply;
        };
      h.faux.setResponses([
        checkpoint(),
        fauxAssistantMessage("Check the first receipt."),
        capture(fauxAssistantMessage("First receipt checked; continue.")),
        capture(checkpoint()),
        fauxAssistantMessage("Check the second receipt."),
        capture(fauxAssistantMessage("Second receipt checked; continue.")),
        capture(complete()),
        fauxAssistantMessage("Both receipts verified."),
      ]);
      await h.session.prompt("Check both receipts.");
      await waitForGoalCompletion(h);

      const compactions = h.session.sessionManager
        .getBranch()
        .filter((entry) => entry.type === "compaction");
      assert.equal(compactEvents, 0, "a turn boundary does not emit session_compact");
      assert.equal(compactions.length, committed ? 2 : 0);
      assert.equal(requests.length, 4);
      for (const [index, text] of requests.entries()) {
        assert.match(text, /Continue working toward the active thread goal/);
        const refresh = committed && index % 2 === 0;
        assert.equal(
          text.includes(escapeXmlText(objective)),
          refresh,
          `objective in delivery ${index}`,
        );
        assert.equal(text.includes("completion audit"), refresh, `audit in delivery ${index}`);
      }
    },
  );
}

nodeTest(
  "native new-goal continuations skip prior archived usage and navigateTree restores prior refresh",
  { timeout: 10_000 },
  async (t) => {
    const h = await fixture(t);
    const previous = h.goal();
    assert.ok(previous);
    const manager = h.session.sessionManager;
    let archivedReads = 0;
    for (let turn = 1; turn <= 4; turn += 1) {
      const usage = {
        activeSeconds: turn,
        get tokensUsed() {
          archivedReads += 1;
          return turn * 2_000;
        },
      };
      manager.appendCustomEntry(CUSTOM_ENTRY_TYPE, {
        ...runtimeUsageEntry(previous),
        usage,
      });
    }
    await h.session.prompt("/goal pause");
    h.faux.setResponses([fauxAssistantMessage("Prior goal checkpoint verified.")]);
    await h.session.prompt("Record the old goal's checkpoint.");
    await h.session.compact();
    const boundary = manager.getBranch().findLast((entry) => entry.type === "compaction");
    assert.ok(boundary);

    const requests: Array<{ text: string; archivedReads: number }> = [];
    const capture =
      (reply: ReturnType<typeof fauxAssistantMessage>): FauxResponseFactory =>
      (context) => {
        const last = context.messages.at(-1);
        assert.equal(last?.role, "user");
        const text = JSON.stringify(last.content);
        assert.match(text, /Continue working toward the active thread goal/);
        requests.push({ text, archivedReads });
        return reply;
      };
    const finished = Promise.withResolvers<undefined>();
    h.faux.setResponses([
      fauxAssistantMessage(
        fauxToolCall("create_goal", {
          objective: "Verify the new receipt",
          replace_existing: true,
        }),
        { stopReason: "toolUse" },
      ),
      () => {
        archivedReads = 0;
        return fauxAssistantMessage("The new goal is active; verify its receipt next.");
      },
      capture(fauxAssistantMessage("Receipt found; check the result next.")),
      capture(complete()),
      () => {
        finished.resolve(undefined);
        return fauxAssistantMessage("New receipt verified.");
      },
    ]);
    await h.session.prompt("Replace the old goal and verify the new receipt.");
    await finished.promise;
    await h.session.waitForIdle();
    const newGoalRequests = requests.splice(0);
    assert.equal(newGoalRequests.length, 2);
    for (const { text } of newGoalRequests) {
      assert.doesNotMatch(text, /untrusted_objective|completion audit/);
    }

    const switched = await h.session.navigateTree(boundary.id, { summarize: false });
    assert.equal(switched.cancelled, false);
    h.faux.setResponses([
      fauxAssistantMessage("Resumed the old goal."),
      capture(fauxAssistantMessage("Old checkpoint re-verified.")),
      capture(complete()),
      fauxAssistantMessage("Old goal verified."),
    ]);
    await h.session.prompt("/goal resume");
    await waitForGoalCompletion(h);
    assert.equal(requests.length, 2);
    const refreshed = requests[0];
    assert.ok(refreshed);
    assert.ok(refreshed.text.includes(escapeXmlText(previous.objective)));
    assert.match(refreshed.text, /completion audit/);
    assert.doesNotMatch(requests[1]?.text ?? "", /untrusted_objective|completion audit/);
    assert.deepEqual(
      newGoalRequests.map((request) => request.archivedReads),
      [0, 0],
      "ordinary continuations for the new goal never decode old usage entries",
    );
  },
);

nodeTest(
  "native default compaction refreshes only the first normal continuation after reload and preserves prefix",
  async (t) => {
    const objective = "Preserve $$HOME, $&, $` and $' literally <&>.";
    const deliveries: Array<{ content: unknown; full: string; compact: string }> = [];
    const h = await fixture(t, {
      customCompactor: false,
      objective,
      extraFactories: [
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
    });
    await h.session.prompt("/goal pause");
    h.faux.setResponses([
      fauxAssistantMessage("Existing verified work."),
      fauxAssistantMessage("## Goal\nPreserve the verified work."),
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
    assert.equal(h.faux.state.callCount, callsBeforeCompaction + 1);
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
    assert.equal(deliveries.length, 2);
    assert.equal(deliveries[0]?.content, deliveries[0]?.full);
    assert.equal(deliveries[1]?.content, deliveries[1]?.compact);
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

nodeTest(
  "custom compactor can filter Goal controls through the existing event bus when it registers first",
  async (t) => {
    let controlsAtConsumer = -1;
    const h = await fixture(t, {
      consumerFirst: true,
      extraFactories: [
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
    });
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
    assert.equal(controlsAtConsumer, 0, "custom compactor filters Goal controls before consuming");
    assert.deepEqual(h.goal(), saved);
  },
);
