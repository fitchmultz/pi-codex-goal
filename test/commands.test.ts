import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { handleGoalCommand, type CommandHost } from "../src/commands.ts";
import { goalDeliveryDetails } from "../src/goal-delivery.ts";
import { createThreadGoal, updateGoalStatus } from "../src/state.ts";
import { CUSTOM_ENTRY_TYPE, MAX_OBJECTIVE_CHARS } from "../src/types.ts";
import { fixture } from "./support/native-fixture.ts";
import { createRuntimeHarness } from "./support/runtime-harness.ts";
import { testUi } from "./support/sdk-fixture.ts";

nodeTest("/goal starts and resumes work through hidden follow-ups", async () => {
  const h = await createRuntimeHarness();
  await h.runCommand("ship the feature");
  const goal = h.snapshot().goal;
  assert.equal(goal?.objective, "ship the feature");
  await h.runCommand("pause");
  await h.runCommand("resume");
  assert.equal(h.snapshot().goal?.status, "active");
  assert.equal(h.sentMessages.length, 2);
  for (const [index, expectedKind] of ["command_start", "command_resume"].entries()) {
    const sent = h.sentMessages[index];
    assert.ok(sent);
    assert.equal(sent.message.customType, CUSTOM_ENTRY_TYPE);
    assert.equal(sent.message.display, false);
    assert.equal(goalDeliveryDetails({ role: "custom", ...sent.message })?.kind, expectedKind);
    assert.ok(typeof sent.message.content === "string");
    assert.match(
      sent.message.content,
      /<untrusted_objective>\nship the feature\n<\/untrusted_objective>/,
    );
    assert.deepEqual(sent.options, { triggerTurn: true, deliverAs: "followUp" });
  }
});

nodeTest(
  "/goal rejects resume on an active or completed goal but allows replacement after completion",
  async (t) => {
    const h = await createRuntimeHarness();
    const confirm = t.mock.method(h.ui, "confirm");
    await h.runCommand("old objective");
    h.clearSentMessages();
    await h.runCommand("resume");
    assert.equal(h.snapshot().goal?.status, "active");
    assert.equal(h.sentMessages.length, 0);

    await h.runTool("update_goal", { status: "complete" });
    const completed = h.snapshot().goal;
    assert.equal(completed?.status, "complete");
    for (const command of ["pause", "resume"]) {
      await h.runCommand(command);
      assert.deepEqual(h.snapshot().goal, completed);
      assert.equal(h.sentMessages.length, 0);
    }

    await h.runCommand("new objective");
    const replacement = h.snapshot().goal;
    assert.equal(replacement?.objective, "new objective");
    assert.equal(replacement.status, "active");
    assert.notEqual(replacement.goalId, completed.goalId);
    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(h.sentMessages.length, 1);
  },
);

nodeTest("/goal completes the resume cancel subcommand", async (t) => {
  const h = await fixture(t);
  const command = h.session.extensionRunner.getCommand("goal");
  const completions = await command?.getArgumentCompletions?.("resume c");
  assert.deepEqual(
    completions?.map(({ value }) => value),
    ["resume cancel"],
  );
});

nodeTest("/goal renders safe notices and dialogs without rewriting the objective", async (t) => {
  const h = await createRuntimeHarness();
  const notify = t.mock.method(h.ui, "notify");
  const confirm = t.mock.method(h.ui, "confirm", async () => false);
  const text = "\x1b[31mship\x1b[0m\x1b]0;hidden\x07\r\n  - [ ] test\x9bnow\n\t- [ ] deploy";
  const checklist = "ship\n  - [ ] test now\n   - [ ] deploy";
  await h.runCommand(text);
  await h.runCommand(`new ${text}`);
  assert.equal(
    confirm.mock.calls[0]?.arguments[1],
    `Current goal:\n${checklist}\n\nNew goal:\nnew ${checklist}`,
  );
  await h.runCommand("pause");
  await h.reloadSession("resume");
  assert.equal(confirm.mock.calls[1]?.arguments[1], `Goal: ${checklist}`);

  for (const [status, label] of [
    ["blocked", "Blocked on"],
    ["waiting", "Waiting for"],
  ] as const) {
    await h.runTool("update_goal", { status, reason: `review ${text}` });
    await h.runCommand("");
    const summary = notify.mock.calls.at(-1)?.arguments[0] ?? "";
    assert.ok(summary.includes(`Objective: ${checklist}\n`));
    assert.ok(summary.includes(`${label}: review ${checklist}\n`));
    assert.equal(h.snapshot().goal?.objective, text);
    await h.runCommand("resume");
  }
});

nodeTest(
  "/goal copy preserves the completed objective and reports clipboard failures",
  async (t) => {
    const objective = "Ship the feature\n- [ ] Verify";
    const completed = updateGoalStatus(createThreadGoal(objective), "complete").goal;
    const unexpected = () => assert.fail("Copy must not change the goal or start work");
    const host: CommandHost = {
      getGenerationSignal: unexpected,
      getGoal: () => completed,
      setGoal: unexpected,
      clearGoal: unexpected,
      cancelProviderLimitAutoResume: unexpected,
      queueGoalTurn: unexpected,
      resumeGoalWithContinuation: unexpected,
    };
    const ui = testUi();
    const notify = t.mock.method(ui, "notify");
    const ctx = { mode: "tui", hasUI: true, ui } as const;
    const copy = t.mock.fn(async (_text: string) => ({ ok: true as const }));
    await handleGoalCommand(host, "copy", ctx, copy);
    assert.deepEqual(
      copy.mock.calls.map(({ arguments: args }) => args),
      [[objective]],
    );
    assert.deepEqual(notify.mock.calls.at(-1)?.arguments, ["Goal objective copied."]);

    await handleGoalCommand(host, "copy", ctx, async () => ({
      ok: false,
      message: "\x1b[31mclipboard unavailable\x1b[0m",
    }));
    assert.deepEqual(notify.mock.calls.at(-1)?.arguments, [
      "Could not copy goal objective: clipboard unavailable",
      "error",
    ]);
  },
);

nodeTest(
  "/goal rejects an oversized replacement before confirmation or provider work",
  async (t) => {
    const h = await fixture(t);
    const initial = h.goal();
    const runner = h.session.extensionRunner;
    const ui = runner.getUIContext();
    const confirm = t.mock.method(ui, "confirm", async () => true);
    const notify = t.mock.method(ui, "notify");
    runner.setUIContext(ui, "tui");

    await h.session.prompt(`/goal ${"x".repeat(MAX_OBJECTIVE_CHARS + 1)}`);

    assert.equal(confirm.mock.callCount(), 0);
    assert.deepEqual(notify.mock.calls.at(-1)?.arguments, [
      `Objective must be ${MAX_OBJECTIVE_CHARS} characters or fewer.`,
      "error",
    ]);
    assert.deepEqual(h.goal(), initial);
    assert.equal(h.faux.state.callCount, 0);
  },
);
