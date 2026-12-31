import assert from "node:assert/strict";
import { test as nodeTest, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";

import { createGoalRuntimeStatus, type StatusContext } from "../src/goal-runtime-status.ts";
import { createThreadGoal } from "../src/state.ts";
import type { ThreadGoal } from "../src/types.ts";
import { createRuntimeHarness, sessionShutdownEvent } from "./support/runtime-harness.ts";
import { testTheme, testTui } from "./support/sdk-fixture.ts";

function statusHarness(t: TestContext, objective: string, mode: StatusContext["mode"] = "tui") {
  let theme = testTheme("dark");
  const widget = t.mock.fn<StatusContext["ui"]["setWidget"]>();
  const footer = t.mock.fn<StatusContext["ui"]["setStatus"]>();
  const ctx: StatusContext = {
    mode,
    ui: {
      setStatus: footer,
      setWidget: widget,
      get theme() {
        return theme;
      },
    },
  };
  const active = createThreadGoal(objective);
  let goal: ThreadGoal | null = active;
  const runtime = createGoalRuntimeStatus({
    getGoalForDisplay: () => goal,
    getGoalStatus: () => goal?.status ?? null,
    getRecoveryAttention: () => null,
    isProviderLimitAutoResumeScheduled: () => false,
  });
  t.after(runtime.stopStatusRefresh);
  return {
    active,
    ctx,
    footer,
    widget,
    setGoal(next: ThreadGoal | null) {
      goal = next;
    },
    setTheme(name: string) {
      theme = testTheme(name);
    },
    component() {
      const content = widget.mock.calls.at(-1)?.arguments[1];
      assert.ok(typeof content === "function");
      return content(testTui(), ctx.ui.theme);
    },
    refresh() {
      runtime.refreshUi(ctx);
    },
  };
}

nodeTest(
  "active and budget-limited goals render below the editor; clearing removes widget and footer",
  (t) => {
    const h = statusHarness(
      t,
      "  first\r\n\t\x1b[31m红色\x1b[0m\x1b]0;fake title\x07\x00\x85next\u2028last  ",
    );
    h.refresh();
    const [key, , options] = h.widget.mock.calls[0]?.arguments ?? [];
    assert.equal(key, "codex-goal-objective");
    assert.equal(options?.placement, "belowEditor");
    assert.deepEqual(h.footer.mock.calls.at(-1)?.arguments, ["codex-goal", "Pursuing goal"]);
    assert.deepEqual(h.component().render(100).map(stripVTControlCharacters), [
      "Goal (active): first 红色 next last",
    ]);

    h.setGoal({ ...h.active, status: "budgetLimited" });
    h.refresh();
    assert.deepEqual(h.component().render(100), [
      h.ctx.ui.theme.fg("error", "Goal (limited by budget): first 红色 next last"),
    ]);

    h.setGoal(null);
    h.refresh();
    assert.equal(h.widget.mock.calls.at(-1)?.arguments[1], undefined);
    assert.equal(h.footer.mock.calls.at(-1)?.arguments[1], undefined);
  },
);

nodeTest("long CJK, emoji, and combining text remains one row as the editor resizes", (t) => {
  const h = statusHarness(t, "修复导出 👩‍💻 é ".repeat(100));
  h.refresh();
  const component = h.component();
  for (const width of [0, 1, 40, 160, 10]) {
    const lines = component.render(width);
    assert.equal(lines.length, 1);
    const line = lines[0] ?? "";
    assert.ok(visibleWidth(line) <= width, `line fits ${width} columns`);
    if (width > 0) {
      assert.match(stripVTControlCharacters(line), /…$/);
    }
  }
});

nodeTest("an existing widget follows the current theme after invalidation", (t) => {
  const h = statusHarness(t, "Export CSV");
  h.refresh();
  const component = h.component();
  const dark = component.render(100)[0];
  h.setTheme("light");
  component.invalidate();
  assert.notEqual(component.render(100)[0], dark);
  assert.deepEqual(component.render(100), [
    h.ctx.ui.theme.fg("accent", "Goal (active): Export CSV"),
  ]);
});

nodeTest("non-terminal modes keep goal status without creating a widget", (t) => {
  for (const mode of ["rpc", "json", "print"] as const) {
    const h = statusHarness(t, "Export CSV", mode);
    h.refresh();
    assert.equal(h.footer.mock.calls.at(-1)?.arguments[1], "Pursuing goal", mode);
    assert.equal(h.widget.mock.callCount(), 0, mode);
  }
});

nodeTest("waiting shows a safe reason, stops the footer clock, and restarts it on wake", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const h = statusHarness(t, "Export CSV");
  h.refresh();
  h.setGoal({
    ...h.active,
    status: "waiting",
    waitingReason: "\x1b[31mExplorer\x1b[0m\n report\tA",
  });
  h.refresh();
  assert.deepEqual(h.component().render(100), [
    h.ctx.ui.theme.fg("warning", "Goal (waiting): Export CSV"),
  ]);
  assert.equal(
    h.footer.mock.calls.at(-1)?.arguments[1],
    "Goal waiting: Explorer report A (/goal resume)",
  );
  const footerCount = h.footer.mock.callCount();
  t.mock.timers.tick(5_000);
  assert.equal(h.footer.mock.callCount(), footerCount);

  h.setGoal(h.active);
  h.refresh();
  const widgetCount = h.widget.mock.callCount();
  h.setGoal({ ...h.active, usage: { tokensUsed: 0, activeSeconds: 3 } });
  t.mock.timers.tick(1_000);
  assert.equal(h.footer.mock.calls.at(-1)?.arguments[1], "Pursuing goal (3s)");
  assert.equal(h.widget.mock.callCount(), widgetCount);
});

nodeTest("session shutdown stops the footer clock when the journal append fails", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1_000 });
  const h = await createRuntimeHarness();
  await h.runCommand("ship it");
  await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: Date.now() });
  const beforeTick = h.footerStatuses.length;
  t.mock.timers.tick(1_000);
  assert.equal(h.footerStatuses.length, beforeTick + 1);

  h.entries.push = () => {
    throw new Error("journal append failed");
  };
  await assert.rejects(h.emit("session_shutdown", sessionShutdownEvent()), /journal append failed/);
  const afterShutdown = h.footerStatuses.length;
  t.mock.timers.tick(1_000);
  assert.equal(h.footerStatuses.length, afterShutdown);
});

nodeTest(
  "commands, tools, and session navigation refresh or clear the objective row",
  async (t) => {
    const h = await createRuntimeHarness({ theme: testTheme("dark") });
    const widget = t.mock.method(h.ui, "setWidget");
    const row = () => {
      const content = widget.mock.calls.at(-1)?.arguments[1];
      return typeof content === "function"
        ? stripVTControlCharacters(content(testTui(), h.ui.theme).render(100).join("\n"))
        : content;
    };
    await h.runTool("create_goal", { objective: "Export CSV" });
    assert.equal(row(), "Goal (active): Export CSV");
    await h.runCommand("pause");
    assert.equal(row(), "Goal (paused): Export CSV");
    await h.runTool("update_goal", { status: "blocked", reason: "Need the CSV schema" });
    assert.equal(row(), "Goal (blocked): Export CSV");
    widget.mock.resetCalls();
    await h.reloadSession("reload");
    assert.equal(row(), "Goal (blocked): Export CSV");
    const blockedBranch = [...h.entries];
    await h.runCommand("resume");
    await h.runTool("update_goal", { status: "complete" });
    assert.equal(row(), undefined);
    h.replaceBranch(blockedBranch);
    await h.emit("session_tree", { type: "session_tree" });
    assert.equal(row(), "Goal (blocked): Export CSV");
    await h.runCommand("clear");
    assert.equal(row(), undefined);
    assert.equal(h.footerStatuses.at(-1), undefined);
  },
);
