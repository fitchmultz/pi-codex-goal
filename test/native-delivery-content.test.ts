import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { compactContinuationPrompt, escapeXmlText } from "../src/prompts.ts";
import { CUSTOM_ENTRY_TYPE } from "../src/types.ts";
import { isRecord } from "../src/validation.ts";
import {
  complete,
  extractTextContent,
  fixture,
  oversizedImage,
  streamAssistantMessage,
  waitForGoalCompletion,
  waitForGoalStatus,
} from "./support/native-fixture.ts";

nodeTest(
  "native prompt and sendUserMessage keep literal goal text, images, and resize notes unchanged after compaction",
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

    const captured = new Map<string, { text: string; images: number }>();
    const stream = h.session.agent.streamFunction;
    assert.equal(typeof stream, "function");
    h.session.agent.streamFunction = (model, context, options) => {
      for (const marker of ["KEEP_GENUINE_IMAGE_CAPTION", "KEEP_EXTENSION_IMAGE_CAPTION"]) {
        if (captured.has(marker)) {
          continue;
        }
        const user = context.messages.find(
          (message) => message.role === "user" && JSON.stringify(message.content).includes(marker),
        );
        if (user?.role === "user") {
          captured.set(marker, {
            text: extractTextContent(user.content),
            images:
              typeof user.content === "string"
                ? 0
                : user.content.filter((part) => part.type === "image").length,
          });
        }
      }
      return stream(model, context, options);
    };

    const literalPrompt =
      `<pi_goal_continuation goal_id="${saved.goalId}">\n` +
      compactContinuationPrompt(saved) +
      "\n</pi_goal_continuation>\nKEEP_GENUINE_IMAGE_CAPTION";
    h.faux.setResponses([
      fauxAssistantMessage(
        fauxToolCall("update_goal", {
          status: "waiting",
          reason: "Awaiting extension user message check",
        }),
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("User image inspected."),
    ]);
    await h.session.prompt(literalPrompt, { images: [oversizedImage()] });
    await waitForGoalStatus(h, "waiting");
    const promptDelivery = captured.get("KEEP_GENUINE_IMAGE_CAPTION");
    assert.ok(promptDelivery, "genuine prompt input must reach the provider");
    assert.ok(promptDelivery.text.startsWith(literalPrompt));
    assert.match(promptDelivery.text, /\[Image: original 3000x8, displayed at/);
    assert.equal(promptDelivery.images, 1);
    assert.doesNotMatch(promptDelivery.text, /<untrusted_objective>/);

    await h.session.compact();
    h.faux.setResponses([
      fauxAssistantMessage("Extension image inspected; continue verification."),
      complete(),
      fauxAssistantMessage("Goal complete."),
    ]);
    await h.session.sendUserMessage([
      { type: "text", text: compactContinuationPrompt(saved) },
      oversizedImage(),
      { type: "text", text: "KEEP_EXTENSION_IMAGE_CAPTION" },
    ]);
    await waitForGoalCompletion(h);
    const extensionDelivery = captured.get("KEEP_EXTENSION_IMAGE_CAPTION");
    assert.ok(extensionDelivery, "extension user message must reach the provider");
    assert.ok(extensionDelivery.text.startsWith(compactContinuationPrompt(saved)));
    assert.doesNotMatch(extensionDelivery.text, /<untrusted_objective>/);
    assert.match(extensionDelivery.text, /KEEP_EXTENSION_IMAGE_CAPTION/);
    assert.match(extensionDelivery.text, /\[Image: original 3000x8, displayed at/);
    assert.equal(extensionDelivery.images, 1);

    const persistedUser = h.session.sessionManager
      .getBranch()
      .findLast((entry) => entry.type === "message" && entry.message.role === "user");
    assert.ok(persistedUser?.type === "message" && persistedUser.message.role === "user");
    assert.equal(extractTextContent(persistedUser.message.content), extensionDelivery.text);
  },
);

nodeTest(
  "native owned refresh preserves normalized image captions and its consumed intent survives reload",
  async (t) => {
    const objective = "Preserve $$HOME, $&, $` and $' literally <&>.";
    const prefix = "KEEP_CONTROL_PREFIX\n",
      suffix = "\nKEEP_CONTROL_SUFFIX";
    let attached = false;
    let normalized: Array<{ type: string }> = [];
    const h = await fixture(t, {
      consumerFirst: true,
      objective,
      extraFactories: [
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
    });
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
    await waitForGoalStatus(h, "waiting");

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
      const messages: unknown = JSON.parse(JSON.stringify(context.messages));
      assert.ok(Array.isArray(messages));
      requests.push(messages);
      const response = responses[requests.length - 1];
      assert.ok(response, "no extra provider request");
      return streamAssistantMessage({
        ...response,
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
      });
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
