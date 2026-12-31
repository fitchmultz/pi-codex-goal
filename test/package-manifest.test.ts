import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test as nodeTest } from "node:test";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";

import { isRecord } from "../src/validation.ts";

const EXPECTED_CREATE_GOAL_COMPLETION_AUDIT_BLOCK = [
  "5. Completion audit",
  "   - Before marking the goal complete, map every explicit requirement in the goal to fresh evidence from files, commands, diffs, tests, screenshots, artifacts, or logs.",
  "   - The goal is not complete if any requirement is unverified, narrowed, deferred, or only probably satisfied.",
  '   - Phrases like "for the scope this is complete", "good enough", "out of scope", or "remaining tech debt" are not valid completion evidence unless the original user task explicitly allowed that limitation.',
].join("\n");

nodeTest(
  "package manifest ships TypeScript extension and prompt entrypoints without OS restrictions",
  () => {
    const manifest: unknown = JSON.parse(readFileSync("package.json", "utf8"));
    assert.ok(isRecord(manifest));
    assert.equal(manifest["os"], undefined);

    const { pi, files } = manifest;
    assert.ok(isRecord(pi));
    assert.deepEqual(pi["extensions"], ["./extensions"]);
    assert.deepEqual(pi["prompts"], ["./prompts"]);
    assert.ok(Array.isArray(files));
    for (const entry of ["extensions", "src", "prompts"]) {
      assert.ok(files.includes(entry), `package.json files must include ${entry}`);
    }
  },
);

nodeTest("create-goal prompt keeps package frontmatter and expected completion-audit text", () => {
  const prompt = readFileSync("prompts/create-goal.md", "utf8").replace(/\r\n/g, "\n");
  const { frontmatter } = parseFrontmatter(prompt);

  assert.equal(
    frontmatter["description"],
    "Convert a plain task into a strict evidence-based pi-codex goal and create it",
  );
  assert.equal(frontmatter["argument-hint"], "<task>");
  assert.match(prompt, /Turn the user task into exactly one durable pi-codex-goal objective/);
  assert.match(prompt, /pass `replace_existing: true`/);
  assert.match(
    prompt,
    /Do not set a token budget limit unless the user explicitly provides a budget\/limit/,
  );
  assert.ok(prompt.includes(EXPECTED_CREATE_GOAL_COMPLETION_AUDIT_BLOCK));
});
