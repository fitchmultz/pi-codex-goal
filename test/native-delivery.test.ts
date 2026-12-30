import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import {
  type Context,
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { compactContinuationPrompt, escapeXmlText } from "../src/prompts.ts";
import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import { isRecord } from "../src/validation.ts";
import {
  complete,
  fixture,
  oversizedImage,
  waitForGoalCompletion,
} from "./support/native-fixture.ts";

nodeTest(
  "native ordinary image input and literal marker data stay unchanged after compaction",
  async (t) => {
    const h = await fixture(t);
    h.session.sessionManager.appendMessage({
      role: "user",
      content: [{ type: "text", text: "Prior verified task" }],
      timestamp: 1,
    });
    h.session.sessionManager.appendMessage(fauxAssistantMessage("Prior verified work."));
    await h.session.compact();
    const saved = h.goal();
    assert.ok(saved);
    h.faux.setResponses([
      fauxAssistantMessage("User image inspected."),
      complete(),
      fauxAssistantMessage("Goal complete."),
    ]);
    const prompts: string[] = [],
      imageCounts: number[] = [];
    const stream = h.session.agent.streamFunction;
    assert.equal(typeof stream, "function");
    h.session.agent.streamFunction = (model, context, options) => {
      const user = context.messages.find(
        (message) =>
          message.role === "user" &&
          JSON.stringify(message.content).includes("KEEP_GENUINE_IMAGE_CAPTION"),
      );
      if (!user || user.role !== "user") {
        return stream(model, context, options);
      }
      prompts.push(
        typeof user.content === "string"
          ? user.content
          : user.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("\n"),
      );
      imageCounts.push(
        typeof user.content === "string"
          ? 0
          : user.content.filter((part) => part.type === "image").length,
      );
      return stream(model, context, options);
    };
    const caption = "KEEP_GENUINE_IMAGE_CAPTION";
    const prompt =
      `<pi_goal_continuation goal_id="${saved.goalId}">\n` +
      compactContinuationPrompt(saved) +
      "\n</pi_goal_continuation>\n" +
      caption;
    await h.session.prompt(prompt, { images: [oversizedImage()] });
    await waitForGoalCompletion(h);
    await h.session.waitForIdle();
    assert.ok(prompts.length > 0, "genuine input must reach the provider");
    const firstPrompt = prompts[0];
    assert.ok(firstPrompt !== undefined);
    assert.ok(firstPrompt.startsWith(prompt));
    assert.match(firstPrompt, /\[Image: original 3000x8, displayed at/);
    assert.equal(imageCounts[0], 1);
    assert.doesNotMatch(firstPrompt, /<untrusted_objective>/);
  },
);

nodeTest(
  "native sendUserMessage keeps its compact control, caption and resize notes after compaction",
  async (t) => {
    const h = await fixture(t);
    h.session.sessionManager.appendMessage({
      role: "user",
      content: [{ type: "text", text: "Prior verified task" }],
      timestamp: 1,
    });
    h.session.sessionManager.appendMessage(fauxAssistantMessage("Prior verified work."));
    await h.session.compact();
    const saved = h.goal();
    assert.ok(saved);
    h.faux.setResponses([
      fauxAssistantMessage("Image inspected; continue verification."),
      complete(),
      fauxAssistantMessage("Goal complete."),
    ]);
    const deliveries: Array<{ text: string; images: number }> = [];
    const stream = h.session.agent.streamFunction;
    assert.equal(typeof stream, "function");
    h.session.agent.streamFunction = (model, context, options) => {
      const user = context.messages.find(
        (message) =>
          message.role === "user" &&
          JSON.stringify(message.content).includes("KEEP_EXTENSION_IMAGE_CAPTION"),
      );
      if (!user || user.role !== "user") {
        return stream(model, context, options);
      }
      deliveries.push({
        text:
          typeof user.content === "string"
            ? user.content
            : user.content
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("\n"),
        images:
          typeof user.content === "string"
            ? 0
            : user.content.filter((part) => part.type === "image").length,
      });
      return stream(model, context, options);
    };
    const caption = "KEEP_EXTENSION_IMAGE_CAPTION";
    await h.session.sendUserMessage([
      { type: "text", text: compactContinuationPrompt(saved) },
      oversizedImage(),
      { type: "text", text: caption },
    ]);
    await waitForGoalCompletion(h);
    const first = deliveries[0];
    assert.ok(first);
    assert.ok(first.text.startsWith(compactContinuationPrompt(saved)));
    assert.doesNotMatch(first.text, /<untrusted_objective>|pi_goal_delivery/);
    assert.match(first.text, /KEEP_EXTENSION_IMAGE_CAPTION/);
    assert.match(first.text, /\[Image: original 3000x8, displayed at/);
    assert.equal(first.images, 1);
    const user = h.session.sessionManager
      .getBranch()
      .findLast((entry) => entry.type === "message" && entry.message.role === "user");
    assert.ok(user?.type === "message" && user.message.role === "user");
    const persisted =
      typeof user.message.content === "string"
        ? user.message.content
        : user.message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n");
    assert.equal(persisted, first.text);
  },
);

for (const pauseBeforeRestore of [true, false]) {
  nodeTest(
    `native queue discard exposes only genuine input; automation ${pauseBeforeRestore ? "stays paused" : "recovers with fresh ownership"}`,
    async (t) => {
      const h = await fixture(t);
      let started!: () => void,
        release = () => {
          /* No provider request is awaiting release. */
        };
      const firstStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const providerContexts: string[] = [],
        sends: unknown[] = [];
      const nativeSend = h.session.sendCustomMessage.bind(h.session);
      h.session.sendCustomMessage = async (message, options) => {
        sends.push(structuredClone(message));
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
          release = () => {
            /* No provider request is awaiting release. */
          };
          stream.push({ type: "done", reason: "stop", message });
          stream.end();
        };
        started();
        return stream;
      };
      h.faux.setResponses([complete(), fauxAssistantMessage("Goal complete.")]);
      const run = h.session.prompt("Initial ordinary input.");
      await firstStarted;
      try {
        await h.session.followUp("KEEP_GENUINE_QUEUED_INPUT");
        await h.session.prompt("/goal pause");
        await h.session.prompt("/goal resume");
        assert.equal(sends.length, 1, "the real custom delivery entered the native queue");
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
          "the public native owner clears queues, but exposes only real user text",
        );
        release();
        await run;
        if (!pauseBeforeRestore) {
          await waitForGoalCompletion(h);
        }
        await h.session.waitForIdle();
        assert.equal(h.goal()?.status, pauseBeforeRestore ? "paused" : "complete");
        h.faux.setResponses([fauxAssistantMessage("Restored genuine input answered.")]);
        await h.session.prompt(expected);
        await h.session.waitForIdle();
        assert.doesNotMatch(
          providerContexts.join("\n"),
          /pi_goal_delivery|pi_goal_continuation|deliveryId|generation/,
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
          JSON.stringify(entries.filter((entry) => entry.type === "message")),
          /pi_goal_delivery|pi_goal_continuation/,
        );
      } finally {
        release();
        await run;
      }
    },
  );
}

nodeTest(
  "native owned refresh preserves normalized image captions and its consumed intent survives reload",
  async (t) => {
    const objective = "Preserve $$HOME, $&, $` and $' literally <&>.";
    const prefix = "KEEP_CONTROL_PREFIX\n",
      suffix = "\nKEEP_CONTROL_SUFFIX";
    let attached = false;
    let normalized: Array<{ type: string }> = [];
    const h = await fixture(
      t,
      false,
      [
        (pi) => {
          pi.on("message_end", (event, ctx) => {
            if (
              attached ||
              event.message.role !== "custom" ||
              event.message.customType !== CUSTOM_ENTRY_TYPE ||
              (isRecord(event.message.details) ? event.message.details["kind"] : undefined) !==
                "continuation"
            ) {
              return;
            }
            const user = ctx.sessionManager
              .getBranch()
              .findLast((entry) => entry.type === "message" && entry.message.role === "user");
            assert.ok(
              user?.type === "message" &&
                user.message.role === "user" &&
                Array.isArray(user.message.content),
            );
            const content = user.message.content;
            normalized = structuredClone(content);
            attached = true;
            assert.ok(typeof event.message.content === "string");
            return {
              message: {
                ...event.message,
                content: [
                  { type: "text", text: prefix + event.message.content + suffix },
                  ...content,
                ],
              },
            };
          });
        },
      ],
      true,
      true,
      objective,
    );
    await h.session.prompt("/goal pause");
    h.faux.setResponses([fauxAssistantMessage("Image recorded.")]);
    await h.session.prompt("KEEP_NORMALIZED_OWNED_CAPTION", { images: [oversizedImage()] });
    await h.session.compact();
    h.faux.setResponses([
      fauxAssistantMessage("Resumed work; ask the explorer to finish verification."),
      fauxAssistantMessage(
        fauxToolCall("update_goal", {
          status: "waiting",
          reason: "Explorer beta will deliver its verification report",
        }),
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Waiting for explorer beta."),
    ]);
    await h.session.prompt("/goal resume");
    const deadline = Date.now() + 5_000;
    while (h.goal()?.status !== "waiting") {
      assert.ok(Date.now() < deadline);
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
    await h.session.waitForIdle();
    const first = h.session.sessionManager
      .getEntries()
      .find(
        (entry) =>
          entry.type === "custom_message" &&
          (isRecord(entry.details) ? entry.details["objectiveRefresh"] : undefined) === true,
      );
    assert.ok(first?.type === "custom_message" && Array.isArray(first.content));
    assert.deepEqual(
      first.content.slice(1),
      normalized,
      "Goal leaves native caption, resized image bytes and coordinate note untouched",
    );
    assert.match(JSON.stringify(first.content), /KEEP_NORMALIZED_OWNED_CAPTION/);
    assert.match(JSON.stringify(first.content), /Image: original 3000x8, displayed at/);
    assert.match(JSON.stringify(first.content[0]), /untrusted_objective/);
    const control = first.content[0];
    assert.ok(control?.type === "text");
    assert.ok(control.text.startsWith(prefix) && control.text.endsWith(suffix));
    assert.ok(
      control.text.includes(escapeXmlText(objective)),
      "text-block refresh preserves all saved replacement-token literals",
    );
    await h.session.reload();
    h.faux.setResponses([
      fauxAssistantMessage("Explorer verification integrated; finish the audit."),
      complete(),
      fauxAssistantMessage("Goal complete."),
    ]);
    await h.session.sendCustomMessage(
      {
        customType: "explorer-beta",
        content: "Explorer beta verified every requirement.",
        display: true,
      },
      { triggerTurn: true },
    );
    await waitForGoalCompletion(h);
    const controls = h.session.sessionManager
      .getEntries()
      .filter(
        (entry) =>
          entry.type === "custom_message" &&
          (isRecord(entry.details) ? entry.details["kind"] : undefined) === "continuation",
      );
    assert.equal(controls.length, 2);
    assert.equal(
      controls.filter(
        (entry) =>
          entry.type === "custom_message" &&
          (isRecord(entry.details) ? entry.details["objectiveRefresh"] : undefined) === true,
      ).length,
      1,
    );
    const last = controls.at(-1);
    assert.ok(last?.type === "custom_message");
    assert.doesNotMatch(
      JSON.stringify(last.content),
      /untrusted_objective|KEEP_NORMALIZED_OWNED_CAPTION/,
    );
  },
);

for (const pendingGenuine of [true, false]) {
  nodeTest(
    `native same-goal generations and duplicates settle with ${pendingGenuine ? "genuine input queued" : "only custom input queued"}`,
    async (t) => {
      const finalized: Record<string, unknown>[] = [];
      const h = await fixture(t, false, [
        (pi) => {
          pi.on("message_end", (event) => {
            if (event.message.role === "custom" && event.message.customType === CUSTOM_ENTRY_TYPE) {
              const { details } = event.message;
              assert.ok(isRecord(details));
              finalized.push(structuredClone(details));
            }
          });
        },
      ]);
      const sent: Array<Parameters<typeof h.session.sendCustomMessage>[0]> = [];
      const send = h.session.sendCustomMessage.bind(h.session);
      h.session.sendCustomMessage = async (message, options) => {
        sent.push(structuredClone(message));
        return send(message, options);
      };
      let release!: () => void, started!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const requests: string[] = [];
      // Hosts can either discard the custom queue on abort or drain it through
      // an inert cancellation turn. Only complete work after an actual delivery.
      const respond = (context: Context) => {
        requests.push(JSON.stringify(context.messages));
        return finalized.at(-1)?.["lifecycle"] === "delivered" && h.goal()?.status === "active"
          ? complete()
          : fauxAssistantMessage("No further goal work requested.");
      };
      h.faux.setResponses([
        async (context) => {
          requests.push(JSON.stringify(context.messages));
          started();
          await held;
          return fauxAssistantMessage("Initial work recorded.");
        },
        respond,
        respond,
        respond,
        respond,
      ]);
      const run = h.session.prompt("Initial work.");
      await ready;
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
        if (pendingGenuine) {
          await h.session.followUp(genuine, [oversizedImage()]);
        }
        release();
        await run;
        await h.session.waitForIdle();
        if (!pendingGenuine) {
          await waitForGoalCompletion(h);
        }
        if (pendingGenuine) {
          assert.ok(
            requests.some(
              (request) =>
                request.includes("KEEP_QUEUED_GENUINE_CAPTION") &&
                request.includes('"type":"image"'),
            ),
            "native queued genuine image input must reach the provider",
          );
        }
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
        assert.equal(
          delivery?.["generation"],
          b["generation"],
          "only the current activation can deliver work, including fresh recovery after native queue discard",
        );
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
        release();
        await run;
      }
    },
  );
}

for (const transition of ["complete", "clear", "replace"] as const) {
  nodeTest(
    `native ${transition} retires queued ownership without losing genuine image input`,
    async (t) => {
      const h = await fixture(t);
      let release!: () => void;
      let held!: () => void;
      const ready = new Promise<void>((resolve) => {
        held = resolve;
      });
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
          held();
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return fauxAssistantMessage("Original work finished.");
        },
        respond,
        respond,
        respond,
      ]);
      const run = h.session.prompt("Advance original work.");
      await ready;
      try {
        await h.session.prompt("/goal pause");
        await h.session.prompt("/goal resume");
        const runner = h.session.extensionRunner;
        if (transition === "clear") {
          await h.session.prompt("/goal clear");
        } else {
          const name = transition === "replace" ? "create_goal" : "update_goal";
          const tool = runner.getToolDefinition(name);
          assert.ok(tool);
          const params =
            transition === "replace"
              ? { objective: "Replacement goal only", replace_existing: true }
              : { status: "complete" };
          await tool.execute(
            "transition",
            params,
            undefined,
            undefined,
            runner.createToolContext("transition", runner.createContext().signal),
          );
        }
        await h.session.followUp("KEEP_CANCELLED_GENERATION_INPUT", [oversizedImage()]);
        release();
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
        release();
        await run;
      }
    },
  );
}

nodeTest(
  "native goal continuations and completion resend every earlier provider message unchanged",
  async (t) => {
    const h = await fixture(t);
    const responses = [
      fauxAssistantMessage("Step one done; the goal continues."),
      fauxAssistantMessage("Step two done; the goal continues."),
      fauxAssistantMessage("Step three done; the goal continues."),
      complete(),
      fauxAssistantMessage("Goal complete."),
    ];
    const requests: unknown[][] = [];
    h.session.agent.streamFunction = (model, context) => {
      // Prompt caches match this request prefix exactly, including the system prompt and tools it carries.
      const messages: unknown = JSON.parse(JSON.stringify(context.messages));
      assert.ok(Array.isArray(messages));
      requests.push(messages);
      const response = responses[requests.length - 1];
      assert.ok(response, "no extra provider request");
      const message = {
        ...response,
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
      };
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({
          type: "done",
          reason: message.stopReason === "toolUse" ? "toolUse" : "stop",
          message,
        });
        stream.end();
      });
      return stream;
    };
    await h.session.prompt("Work through the goal one step per turn.");
    await waitForGoalCompletion(h);
    assert.equal(
      requests.length,
      responses.length,
      "three automatic continuations, completion and its receipt",
    );
    for (let index = 1; index < requests.length; index += 1) {
      const previous = requests[index - 1];
      const current = requests[index];
      assert.ok(previous && current);
      assert.deepEqual(
        current.slice(0, previous.length),
        previous,
        `request ${index} resends request ${index - 1} unchanged`,
      );
    }
  },
);
