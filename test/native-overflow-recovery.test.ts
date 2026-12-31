import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { reconstructGoal, reconstructHostOverflowCapNeedsUserReset } from "../src/state.ts";
import {
  complete,
  fixture,
  forkSnapshot,
  overflowError,
  restoreSession,
  resumeAndComplete,
  streamAssistantMessage,
  waitForGoalCompletion,
} from "./support/native-fixture.ts";

nodeTest(
  "real compact-and-retry settles only after the active goal continuation completes",
  async (t) => {
    const h = await fixture(t, { recover: true });
    const settled: string[] = [];
    h.session.subscribe((event) => {
      if (event.type === "agent_settled") {
        settled.push(h.goal()?.status ?? "none");
      }
    });
    h.faux.setResponses([
      overflowError(),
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
      "one failed attempt, native retry, goal continuation, and tool receipt response",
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
    const h = await fixture(t, { recover: true });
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
      return streamAssistantMessage(
        {
          ...response,
          api: model.api,
          provider: model.provider,
          model: model.id,
          timestamp: Date.now(),
          usage: { ...response.usage, input, totalTokens: input },
        },
        { emitStart: true },
      );
    };
    await h.session.prompt("Perform the goal work.");
    await waitForGoalCompletion(h);
    assert.equal(
      requests,
      3,
      "one successful stop, one automatic goal continuation and its tool receipt",
    );
    assert.partialDeepStrictEqual(
      events.find((event) => event.type === "compaction_end"),
      { reason: "overflow", willRetry: false },
    );
    assert.equal(
      events.filter((event) => event.type === "agent_start").length,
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
  "native exhausted overflow pauses automation and only genuine user input grants another recovery",
  async (t) => {
    const h = await fixture(t, { recover: true });
    h.faux.setResponses([overflowError(), overflowError()]);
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
    h.faux.setResponses([overflowError(), fauxAssistantMessage("Real user recovery succeeded.")]);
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

for (const route of ["resume", "paused resume", "tree"] as const) {
  nodeTest(
    `native ${route} restores unfinished overflow recovery as a truthful pause, not an active stall`,
    async (t) => {
      let snapshot: SessionManager | undefined;
      const h = await fixture(t, {
        recover: true,
        extraFactories:
          route === "resume"
            ? [
                (pi) => {
                  pi.on("session_compact", (_event, ctx) => {
                    snapshot = forkSnapshot(ctx.sessionManager, "interrupted-recovery");
                  });
                },
              ]
            : [],
      });
      h.faux.setResponses([
        overflowError(),
        ...(route === "paused resume"
          ? [overflowError()]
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
        snapshot = forkSnapshot(h.session.sessionManager, "paused-recovery");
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
        restored = await restoreSession(t, h, snapshot, { reason: "resume", uiContext: ui });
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
    },
  );
}
