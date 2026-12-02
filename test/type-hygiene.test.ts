import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test as nodeTest } from "node:test";
import { checkSource } from "../scripts/quality-source.ts";

nodeTest("maintained production sources pass import-boundary validation", () => {
  for (const file of ["src/goal-compaction.ts", "src/tools.ts"]) {
    checkSource(file, readFileSync(file, "utf8"));
  }
});

nodeTest(
  "production cannot depend on test-only code through imports, exports or literal dynamic loads",
  () => {
    for (const source of [
      'import "../test/support/scenarios.ts";',
      'export * from "../test/support/scenarios.ts";',
      'export { createRuntimeHarness } from "../test/support/runtime-harness.ts";',
      'import("../test/support/scenarios.ts");',
      'require("../test/support/scenarios.ts");',
    ]) {
      assert.throws(() => checkSource("src/consumer.ts", source), /production imports test-only/);
      checkSource("test/consumer.test.ts", source);
    }
    checkSource("src/consumer.ts", 'import "./types.ts";');
  },
);
