import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { setEntry } from "../src/state.ts";
import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import { isRecord } from "../src/validation.ts";
import {
  assistantMessage,
  createRuntimeHarness,
  sessionShutdownEvent,
} from "./support/runtime-harness.ts";

nodeTest("create_goal rejects malformed objectives before replacing a goal", async () => {
  const harness = await createRuntimeHarness();
  await harness.runTool("create_goal", { objective: "keep" });
  for (const objective of [undefined, null, 12]) {
    await assert.rejects(
      harness.runTool("create_goal", { objective, replace_existing: true }),
      /Objective must be a string/,
    );
  }
  assert.equal(harness.snapshot().goal?.objective, "keep");
});

nodeTest("update_goal rejects command-only statuses before changing the goal", async () => {
  const harness = await createRuntimeHarness();
  await harness.runTool("create_goal", { objective: "keep" });
  await assert.rejects(
    harness.runTool("update_goal", { status: "paused" }),
    /Status must be complete, blocked, or waiting/,
  );
  assert.equal(harness.snapshot().goal?.status, "active");
});

nodeTest(
  "session resume of a saved over-budget paused goal stays budgetLimited without follow-up turn",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runTool("create_goal", { objective: "ship it" });
    await harness.runCommand("pause");
    const paused = harness.snapshot().goal;
    assert.ok(paused);
    assert.equal(paused.status, "paused");

    harness.entries.push({
      type: "custom",
      id: "entry-over-budget-paused",
      parentId: null,
      timestamp: new Date(0).toISOString(),
      customType: CUSTOM_ENTRY_TYPE,
      data: setEntry(
        {
          ...paused,
          tokenBudget: 10,
          usage: { tokensUsed: 10, activeSeconds: paused.usage.activeSeconds },
        },
        "runtime",
      ),
    });
    harness.clearSentMessages();

    await harness.emit("session_start", { type: "session_start", reason: "resume" });

    assert.equal(harness.snapshot().goal?.status, "budgetLimited");
    assert.equal(harness.sentMessages.length, 0);
  },
);

nodeTest("session resume prompt can reactivate a paused goal", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
  await harness.emit("turn_end", {
    type: "turn_end",
    turnIndex: 0,
    message: assistantMessage("aborted", { input: 8, output: 2 }),
    toolResults: [],
  });
  harness.clearSentMessages();

  await harness.emit("session_start", { type: "session_start", reason: "resume" });

  assert.equal(harness.snapshot().goal?.status, "active");
  assert.equal(harness.sentMessages.length, 1);
  const sentUserMessage = harness.sentMessages[0];
  assert.ok(sentUserMessage);
  assert.deepEqual(sentUserMessage.options, { triggerTurn: true, deliverAs: "followUp" });
  const content = sentUserMessage.message.content;
  if (typeof content !== "string") {
    assert.fail("Expected session resume to send a user continuation prompt.");
  }
  assert.match(content, /<untrusted_objective>/);
});

for (const [dialog, action] of [
  ["resume", "shutdown"],
  ["replace", "shutdown"],
  ["replace", "clear"],
] as const) {
  nodeTest(
    `${action} cancels a pending ${dialog} confirmation and ignores late approval`,
    async () => {
      const harness = await createRuntimeHarness();
      await harness.runCommand("original");
      await harness.runCommand("pause");
      harness.clearSentMessages();
      const answer = Promise.withResolvers<boolean>();
      let signal: AbortSignal | undefined;
      harness.ui.confirm = (_title, _message, options) => {
        signal = options?.signal;
        return answer.promise;
      };
      const pending =
        dialog === "resume"
          ? harness.emit("session_start", { type: "session_start", reason: "resume" })
          : harness.runCommand("replacement");
      if (action === "shutdown") {
        await harness.emit("session_shutdown", sessionShutdownEvent());
      } else {
        await harness.runCommand("clear");
      }
      const beforeApproval = harness.snapshot();
      answer.resolve(true);
      await pending;
      assert.deepEqual(harness.snapshot(), beforeApproval);
      assert.equal(beforeApproval.goal?.status, action === "clear" ? undefined : "paused");
      assert.equal(harness.sentMessages.length, 0);
      assert.equal(signal?.aborted, true);
    },
  );
}

nodeTest("goal tools return Codex-shaped response details", async () => {
  const harness = await createRuntimeHarness();
  const created = await harness.runTool("create_goal", {
    objective: "ship it",
    token_budget: 500_000,
  });
  assert.ok(isRecord(created.details) && isRecord(created.details["goal"]));

  assert.equal(created.details["goal"]["objective"], "ship it");
  assert.equal(created.details["goal"]["tokenBudget"], 500_000);
  assert.equal(created.details["remainingTokens"], 500_000);
  assert.equal(created.details["completionBudgetReport"], null);
  const [content] = created.content;
  assert.ok(content?.type === "text");
  assert.deepEqual(JSON.parse(content.text), {
    goal: created.details["goal"],
    remainingTokens: 500_000,
    completionBudgetReport: null,
  });

  const completed = await harness.runTool("update_goal", { status: "complete" });
  assert.ok(isRecord(completed.details));
  assert.ok(typeof completed.details["completionBudgetReport"] === "string");
  assert.match(
    completed.details["completionBudgetReport"],
    /^Goal achieved\. Report final budget usage to the user:/,
  );
});
