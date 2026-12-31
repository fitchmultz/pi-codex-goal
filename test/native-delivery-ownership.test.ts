import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import {
  type Context,
  createAssistantMessageEventStream,
  fauxAssistantMessage,
} from "@earendil-works/pi-ai";
import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import { isRecord } from "../src/validation.ts";
import {
  complete,
  fixture,
  oversizedImage,
  waitForGoalCompletion,
} from "./support/native-fixture.ts";

for (const pauseBeforeRestore of [true, false]) {
  nodeTest(
    `native queue discard exposes only genuine input; automation ${pauseBeforeRestore ? "stays paused" : "recovers with fresh full-goal ownership"}`,
    async (t) => {
      const h = await fixture(t);
      const started = Promise.withResolvers<undefined>();
      let release: (() => void) | undefined;
      const providerContexts: string[] = [];
      let customSends = 0;
      const nativeSend = h.session.sendCustomMessage.bind(h.session);
      h.session.sendCustomMessage = async (message, options) => {
        customSends += 1;
        return nativeSend(message, options);
      };
      const nativeStream = h.session.agent.streamFunction;
      assert.equal(typeof nativeStream, "function");
      let requests = 0;
      h.session.agent.streamFunction = (model, context, options) => {
        providerContexts.push(JSON.stringify(context.messages));
        if (requests++ > 0) {
          return nativeStream(model, context, options);
        }
        const stream = createAssistantMessageEventStream();
        const message = {
          ...fauxAssistantMessage("Initial work recorded."),
          api: model.api,
          provider: model.provider,
          model: model.id,
        };
        release = () => {
          release = undefined;
          stream.push({ type: "done", reason: "stop", message });
          stream.end();
        };
        started.resolve(undefined);
        return stream;
      };
      h.faux.setResponses([complete(), fauxAssistantMessage("Goal complete.")]);
      const run = h.session.prompt("Initial ordinary input.");
      await started.promise;
      try {
        await h.session.followUp("KEEP_GENUINE_QUEUED_INPUT");
        await h.session.prompt("/goal pause");
        await h.session.prompt("/goal resume");
        assert.equal(customSends, 1, "the real custom delivery entered the native queue");
        assert.deepEqual(h.session.getFollowUpMessages(), ["KEEP_GENUINE_QUEUED_INPUT"]);
        if (pauseBeforeRestore) {
          await h.session.prompt("/goal pause");
        }
        const restored = h.session.clearQueue();
        assert.deepEqual(restored, { steering: [], followUp: ["KEEP_GENUINE_QUEUED_INPUT"] });
        const expected = restored.followUp[0];
        assert.ok(expected !== undefined && expected.length > 0);
        assert.equal(
          h.session.pendingMessageCount,
          0,
          "clearing the queue exposes only genuine user text",
        );
        release?.();
        await run;
        if (pauseBeforeRestore) {
          await h.session.waitForIdle();
          assert.equal(h.goal()?.status, "paused");
          assert.equal(requests, 1, "paused goal stays paused without hidden reactivation");
        } else {
          await waitForGoalCompletion(h);
          assert.equal(h.goal()?.status, "complete");
          assert.ok(
            providerContexts.some((context) => context.includes("<untrusted_objective>")),
            "discarded command_resume triggers a full-goal refresh on recovered continuation",
          );
        }
        h.faux.setResponses([fauxAssistantMessage("Restored genuine input answered.")]);
        await h.session.prompt(expected);
        await h.session.waitForIdle();
        assert.equal(h.goal()?.status, pauseBeforeRestore ? "paused" : "complete");
        assert.doesNotMatch(
          providerContexts.join("\n"),
          /\b(?:deliveryId|generation|objectiveRefresh)\b/,
        );
        const entries = h.session.sessionManager.getEntries();
        const users = entries.filter(
          (entry) => entry.type === "message" && entry.message.role === "user",
        );
        assert.equal(users.length, 2);
        assert.ok(
          users.some(
            (entry) =>
              entry.type === "message" &&
              JSON.stringify(entry.message).includes(expected.replaceAll("\n", "\\n")),
          ),
        );
        assert.doesNotMatch(
          JSON.stringify(users),
          /\b(?:deliveryId|generation|objectiveRefresh)\b/,
        );
      } finally {
        release?.();
        await run;
      }
    },
  );
}

nodeTest(
  "native same-goal generations cancel stale work, preserve queued image input, and reject replays",
  async (t) => {
    const finalized: Record<string, unknown>[] = [];
    const h = await fixture(t, {
      extraFactories: [
        (pi) => {
          pi.on("message_end", (event) => {
            if (event.message.role === "custom" && event.message.customType === CUSTOM_ENTRY_TYPE) {
              const { details } = event.message;
              assert.ok(isRecord(details));
              finalized.push(structuredClone(details));
            }
          });
        },
      ],
    });
    const sent: Array<Parameters<typeof h.session.sendCustomMessage>[0]> = [];
    const send = h.session.sendCustomMessage.bind(h.session);
    h.session.sendCustomMessage = async (message, options) => {
      sent.push(structuredClone(message));
      return send(message, options);
    };
    const held = Promise.withResolvers<undefined>();
    const ready = Promise.withResolvers<undefined>();
    const requests: string[] = [];
    const respond = (context: Context) => {
      requests.push(JSON.stringify(context.messages));
      return finalized.at(-1)?.["lifecycle"] === "delivered" && h.goal()?.status === "active"
        ? complete()
        : fauxAssistantMessage("No further goal work requested.");
    };
    h.faux.setResponses([
      async (context) => {
        requests.push(JSON.stringify(context.messages));
        ready.resolve(undefined);
        await held.promise;
        return fauxAssistantMessage("Initial work recorded.");
      },
      respond,
      respond,
      respond,
      respond,
    ]);
    const run = h.session.prompt("Initial work.");
    await ready.promise;
    try {
      await h.session.prompt("/goal pause");
      await h.session.prompt("/goal resume");
      await h.session.prompt("/goal pause");
      await h.session.prompt("/goal resume");
      assert.equal(sent.length, 2);
      const [old, current] = sent;
      assert.ok(old && current);
      const a = old.details;
      const b = current.details;
      assert.ok(isRecord(a) && isRecord(b));
      assert.ok(typeof a["goalId"] === "string");
      assert.equal(a["goalId"], b["goalId"]);
      assert.notEqual(a["generation"], b["generation"]);
      assert.notEqual(a["deliveryId"], b["deliveryId"]);
      const genuine = `<pi_goal_continuation goal_id="${a["goalId"]}">\nKEEP_QUEUED_GENUINE_CAPTION\n</pi_goal_continuation>`;
      await h.session.followUp(genuine, [oversizedImage()]);
      held.resolve(undefined);
      await run;
      await h.session.waitForIdle();
      assert.ok(
        requests.some(
          (request) =>
            request.includes("KEEP_QUEUED_GENUINE_CAPTION") && request.includes('"type":"image"'),
        ),
        "native queued genuine image input must reach the provider",
      );
      assert.equal(h.goal()?.status, "complete");
      assert.ok(
        finalized.some(
          (details) =>
            details["deliveryId"] === a["deliveryId"] && details["lifecycle"] === "cancelled",
        ),
      );
      const delivered = finalized.filter((details) => details["lifecycle"] === "delivered");
      assert.equal(delivered.length, 1);
      const [delivery] = delivered;
      assert.equal(delivery?.["goalId"], b["goalId"]);
      assert.notEqual(delivery?.["deliveryId"], a["deliveryId"]);
      assert.equal(delivery?.["generation"], b["generation"]);

      const calls = h.faux.state.callCount;
      const originalHistory = structuredClone(h.session.messages);
      await h.session.sendCustomMessage(current, { triggerTurn: true });
      await h.session.waitForIdle();
      assert.equal(h.faux.state.callCount, calls, "an exact duplicate cannot run again");
      assert.deepEqual(h.session.messages.slice(0, originalHistory.length), originalHistory);
      await h.session.reload();
      await h.session.sendCustomMessage(old, { triggerTurn: true });
      await h.session.waitForIdle();
      assert.equal(h.faux.state.callCount, calls, "a new runtime cannot revive old ownership");
      h.faux.setResponses([fauxAssistantMessage("New genuine request answered.")]);
      await h.session.prompt(genuine, { images: [oversizedImage()] });
      await h.session.waitForIdle();
      assert.equal(h.faux.state.callCount, calls + 1);
    } finally {
      held.resolve(undefined);
      await run;
    }
  },
);

for (const transition of ["clear", "replace"] as const) {
  nodeTest(
    `native ${transition} retires queued ownership without losing genuine image input`,
    async (t) => {
      const h = await fixture(t);
      const held = Promise.withResolvers<undefined>();
      const ready = Promise.withResolvers<undefined>();
      const requests: string[] = [];
      const respond = (context: Context) => {
        const request = JSON.stringify(context.messages);
        requests.push(request);
        return transition === "replace" &&
          request.includes("KEEP_CANCELLED_GENERATION_INPUT") &&
          h.goal()?.status === "active"
          ? complete()
          : fauxAssistantMessage("Only current work and genuine input are runnable.");
      };
      h.faux.setResponses([
        async () => {
          ready.resolve(undefined);
          await held.promise;
          return fauxAssistantMessage("Original work finished.");
        },
        respond,
        respond,
        respond,
      ]);
      const run = h.session.prompt("Advance original work.");
      await ready.promise;
      try {
        await h.session.prompt("/goal pause");
        await h.session.prompt("/goal resume");
        if (transition === "clear") {
          await h.session.prompt("/goal clear");
        } else {
          const runner = h.session.extensionRunner;
          const tool = runner.getToolDefinition("create_goal");
          assert.ok(tool);
          await tool.execute(
            "transition",
            { objective: "Replacement goal only", replace_existing: true },
            undefined,
            undefined,
            runner.createToolContext("transition", runner.createContext().signal),
          );
        }
        await h.session.followUp("KEEP_CANCELLED_GENERATION_INPUT", [oversizedImage()]);
        held.resolve(undefined);
        await run;
        if (transition === "replace") {
          await waitForGoalCompletion(h);
        }
        await h.session.waitForIdle();
        assert.ok(
          requests.some(
            (request) =>
              request.includes("KEEP_CANCELLED_GENERATION_INPUT") &&
              request.includes('"type":"image"'),
          ),
        );
        assert.ok(
          requests.every((request) => !request.includes("untrusted_objective")),
          "retired original command prompt never reaches the provider",
        );
        const cancelled = h.session.sessionManager
          .getEntries()
          .filter(
            (entry) =>
              entry.type === "custom_message" &&
              (isRecord(entry.details) ? entry.details["lifecycle"] : undefined) === "cancelled",
          );
        assert.equal(
          cancelled.length,
          1,
          "the stale delivery is cancelled and persisted exactly once",
        );
        assert.equal(h.goal()?.status ?? null, transition === "clear" ? null : "complete");
      } finally {
        held.resolve(undefined);
        await run;
      }
    },
  );
}
