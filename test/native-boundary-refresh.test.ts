import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import {
  fauxAssistantMessage,
  fauxToolCall,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { escapeXmlText } from "../src/prompts.ts";
import { runtimeUsageEntry } from "../src/state.ts";
import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import { complete, fixture, waitForGoalCompletion } from "./support/native-fixture.ts";

for (const boundary of ["retain-none", "retained-tail", "withdrawn"] as const) {
  nodeTest(`native ${boundary} boundary refreshes Goal only when committed`, async (t) => {
    const objective = "Ship the checked result <with evidence>.";
    const requests: string[] = [];
    let compactEvents = 0;
    const h = await fixture(
      t,
      false,
      [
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
            return {
              entries: [
                ...event.entries,
                {
                  type: "compaction",
                  summary: "Continue checking the receipt.",
                  firstKeptEntryId: boundary === "retained-tail" ? event.messageEntryId : null,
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
            if (boundary === "withdrawn") {
              return { entries: event.entries.filter((entry) => entry.type !== "compaction") };
            }
            return;
          });
        },
      ],
      false,
      false,
      objective,
    );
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
    const committed = boundary !== "withdrawn";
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
  });
}

nodeTest(
  "native continuations for a new goal do not replay archived usage from the previous goal",
  { timeout: 10_000 },
  async (t) => {
    const h = await fixture(t);
    const previous = h.goal();
    assert.ok(previous);
    const manager = h.session.sessionManager;
    let archivedReads = 0;
    for (let turn = 1; turn <= 256; turn += 1) {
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
