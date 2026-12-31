import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import {
  fauxAssistantMessage,
  fauxToolCall,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { escapeXmlText } from "../src/prompts.ts";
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
