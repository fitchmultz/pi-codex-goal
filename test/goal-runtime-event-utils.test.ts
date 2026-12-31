import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { isErrorAssistantMessage } from "../src/recovery.ts";

nodeTest(
  "assistant error detection accepts partial provider metadata but rejects malformed fields",
  () => {
    const error = { role: "assistant", stopReason: "error" };
    assert.equal(isErrorAssistantMessage(error), true);
    assert.equal(isErrorAssistantMessage({ ...error, usage: { input: 2, output: 1 } }), true);
    for (const metadata of [
      { errorMessage: 429 },
      { provider: {} },
      { usage: null },
      { usage: { input: 2 } },
      { usage: { input: 2, output: Infinity } },
      { usage: { input: 2, output: 1, cacheRead: null } },
      { usage: { input: 2, output: 1, cacheWrite: "1" } },
    ]) {
      assert.equal(isErrorAssistantMessage({ ...error, ...metadata }), false);
    }
  },
);
