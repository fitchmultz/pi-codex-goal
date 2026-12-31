import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { Value } from "typebox/value";

import { formatFooterStatus } from "../src/format.ts";
import { CUSTOM_ENTRY_TYPE, goalCustomEntrySchema } from "../src/types.ts";
import {
  assistantMessage,
  createRuntimeHarness,
  emitPersistentAssistantError,
  emitToolExecutionEnd,
  type RuntimeHarness,
  userBeforeAgentStartEvent,
} from "./support/runtime-harness.ts";

function assistantToolUseMessage(
  input: number,
  output: number,
  toolCalls: ReadonlyArray<{ id: string; name: string }>,
): AssistantMessage {
  return {
    ...assistantMessage("toolUse", { input, output }),
    content: toolCalls.map((toolCall) => ({
      type: "toolCall" as const,
      id: toolCall.id,
      name: toolCall.name,
      arguments: {},
    })),
  };
}

async function emitTurn(
  harness: RuntimeHarness,
  turnIndex: number,
  message: AssistantMessage,
): Promise<void> {
  await harness.emit("turn_start", {
    type: "turn_start",
    turnIndex,
    timestamp: turnIndex + 1,
  });
  await harness.emit("turn_end", {
    type: "turn_end",
    turnIndex,
    message,
    toolResults: [],
  });
}

nodeTest("aborted turns pause goals and do not queue continuation", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  harness.clearSentMessages();

  await emitTurn(
    harness,
    0,
    assistantMessage("aborted", {
      input: 40,
      output: 2,
      cacheRead: 500,
      cacheWrite: 600,
      totalTokens: 1_142,
    }),
  );

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "paused");
  assert.equal(goal.usage.tokensUsed, 42);
  assert.equal(harness.sentMessages.length, 0);
});

nodeTest(
  "resuming between aborted turn_end and agent_end does not count the response twice",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runTool("create_goal", { objective: "ship it" });
    const message = assistantMessage("aborted", { input: 40, output: 2 });
    await emitTurn(harness, 0, message);
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 42);

    await harness.runCommand("resume");
    await harness.emit("agent_end", { type: "agent_end", messages: [message] });

    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 42);
  },
);

nodeTest("a new user-driven agent start leaves a paused goal paused", async () => {
  const harness = await createRuntimeHarness();
  await harness.runCommand("ship it");
  await emitTurn(harness, 0, assistantMessage("aborted", { input: 8, output: 2 }));

  await harness.emit("before_agent_start", userBeforeAgentStartEvent("continue"));

  assert.equal(harness.snapshot().goal?.status, "paused");
  assert.equal(harness.snapshot().goal?.usage.tokensUsed, 10);
});

nodeTest(
  "update_goal charges the current assistant message when a historical call reuses its ID",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runTool("create_goal", { objective: "ship it" });

    harness.appendMessage(assistantToolUseMessage(7, 3, [{ id: "", name: "update_goal" }]));
    const message = assistantToolUseMessage(100, 20, [{ id: "", name: "update_goal" }]);
    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
    harness.appendMessage(message);
    await harness.runTool("update_goal", { status: "complete" }, "");
    await harness.emit("turn_end", { type: "turn_end", turnIndex: 0, message, toolResults: [] });

    assert.equal(harness.snapshot().goal?.status, "complete");
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 120);
    assert.equal(harness.sentMessages.length, 0);
  },
);

nodeTest(
  "direct update_goal execution without a matching latest assistant entry contributes zero",
  async () => {
    const harness = await createRuntimeHarness();
    await harness.runTool("create_goal", { objective: "ship it" });

    harness.appendMessage(assistantToolUseMessage(7, 3, [{ id: "", name: "update_goal" }]));
    harness.appendMessage(assistantToolUseMessage(100, 20, [{ id: "bash-call", name: "bash" }]));
    const callingMessage = assistantToolUseMessage(100, 20, [{ id: "", name: "update_goal" }]);
    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
    await harness.runTool("update_goal", { status: "complete" }, "");
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: callingMessage,
      toolResults: [],
    });

    assert.equal(harness.snapshot().goal?.status, "complete");
    assert.equal(harness.snapshot().goal?.usage.tokensUsed, 0);
    assert.equal(harness.sentMessages.length, 0);
  },
);

nodeTest("duplicate update_goal completion does not double count its calling turn", async () => {
  const harness = await createRuntimeHarness();
  await harness.runTool("create_goal", { objective: "ship it" });

  const message = assistantToolUseMessage(100, 20, [{ id: "update-call", name: "update_goal" }]);
  await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
  harness.appendMessage(message);
  await harness.runTool("update_goal", { status: "complete" }, "update-call");
  await harness.runTool("update_goal", { status: "complete" }, "update-call");
  await harness.emit("turn_end", { type: "turn_end", turnIndex: 0, message, toolResults: [] });

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "complete");
  assert.equal(goal.usage.tokensUsed, 120);
  assert.equal(
    harness.entries.filter(
      (entry) =>
        entry.type === "custom" &&
        entry.customType === CUSTOM_ENTRY_TYPE &&
        Value.Check(goalCustomEntrySchema, entry.data) &&
        entry.data.kind === "set" &&
        entry.data.goal.status === "complete",
    ).length,
    1,
  );
  assert.equal(harness.sentMessages.length, 0);
});

nodeTest("update_goal counts a multi-tool assistant message once", async () => {
  const harness = await createRuntimeHarness();
  await harness.runTool("create_goal", { objective: "ship it" });

  const message = assistantToolUseMessage(100, 20, [
    { id: "bash-call", name: "bash" },
    { id: "update-call", name: "update_goal" },
  ]);
  await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
  harness.appendMessage(message);
  await emitToolExecutionEnd(harness);
  harness.appendMessage({
    role: "toolResult",
    toolCallId: "bash-call",
    toolName: "bash",
    content: [{ type: "text", text: "done" }],
    isError: false,
    timestamp: 1,
  });
  await harness.runTool("update_goal", { status: "complete" }, "update-call");
  await harness.emit("turn_end", { type: "turn_end", turnIndex: 0, message, toolResults: [] });

  assert.equal(harness.snapshot().goal?.status, "complete");
  assert.equal(harness.snapshot().goal?.usage.tokensUsed, 120);
  assert.equal(harness.sentMessages.length, 0);
});

nodeTest("update_goal preserves completion when its calling turn crosses the budget", async () => {
  const harness = await createRuntimeHarness();
  await harness.runTool("create_goal", { objective: "ship it", token_budget: 500_000 });

  const message = assistantToolUseMessage(499_999, 2, [{ id: "update-call", name: "update_goal" }]);
  await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
  harness.appendMessage(message);
  const result = await harness.runTool("update_goal", { status: "complete" }, "update-call");
  assert.match(JSON.stringify(result), /tokens used: 500,001 of 500,000/);
  await harness.emit("turn_end", { type: "turn_end", turnIndex: 0, message, toolResults: [] });

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "complete");
  assert.equal(goal.usage.tokensUsed, 500_001);
  assert.equal(harness.sentMessages.length, 0);
});

nodeTest("successful budget-crossing turn clears stale recovery footer attention", async () => {
  const harness = await createRuntimeHarness();
  await harness.runTool("create_goal", { objective: "ship it", token_budget: 500_000 });
  harness.clearSentMessages();
  harness.footerStatuses.length = 0;

  await emitPersistentAssistantError(harness, 0, "websocket closed");
  assert.equal(harness.snapshot().goal?.status, "active");
  assert.match(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);

  await emitTurn(harness, 1, assistantMessage("stop", { input: 499_998, output: 3 }));

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "budgetLimited");
  assert.equal(goal.usage.tokensUsed, 500_003);
  assert.equal(harness.footerStatuses.at(-1), formatFooterStatus(goal));
  assert.match(harness.footerStatuses.at(-1) ?? "", /Goal unmet/);
  assert.doesNotMatch(harness.footerStatuses.at(-1) ?? "", /Goal recovery pending/);
});

nodeTest("budget crossing sends one hidden budget-limit steering message", async () => {
  const harness = await createRuntimeHarness();
  await harness.runTool("create_goal", { objective: "ship it", token_budget: 500_000 });

  await emitTurn(harness, 0, assistantMessage("toolUse", { input: 499_998, output: 3 }));

  const goal = harness.snapshot().goal;
  assert.equal(goal?.status, "budgetLimited");
  assert.equal(goal.usage.tokensUsed, 500_001);
  assert.equal(harness.sentMessages.length, 1);
  assert.partialDeepStrictEqual(harness.sentMessages[0]?.message.details, {
    kind: "budget_limit",
    goalId: goal.goalId,
  });

  await emitToolExecutionEnd(harness);
  assert.equal(harness.sentMessages.length, 1);
});

for (const complete of [false, true] as const) {
  nodeTest(
    `pause/resume preserves response tokens through tool execution (complete: ${complete})`,
    async () => {
      const harness = await createRuntimeHarness();
      await harness.runTool("create_goal", { objective: "ship it" });
      await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
      const message = assistantToolUseMessage(100, 20, [
        { id: "bash-call", name: "bash" },
        ...(complete ? [{ id: "update-call", name: "update_goal" }] : []),
      ]);
      harness.appendMessage(message);
      await harness.runCommand("pause");
      await harness.runCommand("resume");
      await emitToolExecutionEnd(harness);
      if (complete) {
        await harness.runTool("update_goal", { status: "complete" }, "update-call");
      }
      await harness.emit("turn_end", { type: "turn_end", turnIndex: 0, message, toolResults: [] });

      const goal = harness.snapshot().goal;
      assert.equal(goal?.status, complete ? "complete" : "active");
      assert.equal(goal.usage.tokensUsed, 120);
    },
  );
}

for (const replacementSource of ["command", "tool"] as const) {
  nodeTest(
    `${replacementSource} replacement counts tool time without claiming the old response's tokens`,
    async (t) => {
      t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
      const harness = await createRuntimeHarness();
      await harness.runTool("create_goal", { objective: "old goal" });
      await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1 });
      const message = assistantToolUseMessage(100, 20, [
        { id: "create-call", name: "create_goal" },
        { id: "update-call", name: "update_goal" },
      ]);
      if (replacementSource === "command") {
        await harness.runCommand("new goal");
        harness.appendMessage(message);
      } else {
        harness.appendMessage(message);
        await harness.runTool(
          "create_goal",
          { objective: "new goal", replace_existing: true },
          "create-call",
        );
      }
      const replacement = harness.snapshot().goal;
      assert.equal(replacement?.objective, "new goal");

      await emitToolExecutionEnd(harness);
      t.mock.timers.tick(5_000);
      await emitToolExecutionEnd(harness);
      if (replacementSource === "command") {
        await assert.rejects(
          harness.runTool("update_goal", { status: "complete" }, "update-call"),
          /Goal changed while this response was running/,
        );
      } else {
        await harness.runTool("update_goal", { status: "complete" }, "update-call");
      }
      await harness.emit("turn_end", { type: "turn_end", turnIndex: 0, message, toolResults: [] });

      const goal = harness.snapshot().goal;
      assert.equal(goal?.goalId, replacement.goalId);
      assert.equal(goal.status, replacementSource === "command" ? "active" : "complete");
      assert.equal(goal.usage.tokensUsed, 0);
      assert.equal(goal.usage.activeSeconds, 5);
      assert.equal(harness.sentMessages.length, replacementSource === "command" ? 1 : 0);

      if (replacementSource === "command") {
        await harness.emit("turn_start", { type: "turn_start", turnIndex: 1, timestamp: 2 });
        harness.appendMessage(
          assistantToolUseMessage(10, 2, [{ id: "finish-new", name: "update_goal" }]),
        );
        await harness.runTool("update_goal", { status: "complete" }, "finish-new");
        assert.equal(harness.snapshot().goal?.status, "complete");
        assert.equal(harness.snapshot().goal?.usage.tokensUsed, 12);
      }
    },
  );
}
