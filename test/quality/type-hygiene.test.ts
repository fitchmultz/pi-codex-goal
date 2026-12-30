import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test as nodeTest, type TestContext } from "node:test";
import { isRecord } from "../../src/validation.ts";

const root = resolve(import.meta.dirname, "../..");
const oxlintBin = join(root, "node_modules/oxlint/bin/oxlint");

function createLintProject(t: TestContext): string {
  const scratch = mkdtempSync(join(tmpdir(), "goal-boundary-"));
  const directory = join(scratch, "repo");
  t.after(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  mkdirSync(directory, { recursive: true });
  symlinkSync(join(root, "node_modules"), join(scratch, "node_modules"), "junction");
  mkdirSync(join(directory, "scripts"), { recursive: true });
  mkdirSync(join(directory, "src/test"), { recursive: true });
  mkdirSync(join(directory, "test/support"), { recursive: true });
  copyFileSync(
    join(root, "scripts/oxlint-suppressions-plugin.mjs"),
    join(directory, "scripts/oxlint-suppressions-plugin.mjs"),
  );
  copyFileSync(join(root, ".oxlintrc.json"), join(directory, ".oxlintrc.json"));
  copyFileSync(join(root, ".gitignore"), join(directory, ".gitignore"));
  writeFileSync(join(directory, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(
    join(directory, "tsconfig.json"),
    JSON.stringify({ extends: join(root, "tsconfig.json"), include: ["**/*.ts", "**/*.mjs"] }),
  );
  writeFileSync(join(directory, "src/types.ts"), "export const ok = 1;\n");
  writeFileSync(join(directory, "src/test/fixture.ts"), "export const nested = 2;\n");
  writeFileSync(join(directory, "test/support/scenarios.ts"), "export const scenario = 1;\n");
  writeFileSync(
    join(directory, "test/support/runtime-harness.ts"),
    "export function createRuntimeHarness(): number {\n  return 1;\n}\n",
  );
  return directory;
}

function writeFiles(directory: string, files: Readonly<Record<string, string>>): void {
  for (const [file, source] of Object.entries(files)) {
    const target = join(directory, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source);
  }
}

function lintJson(
  directory: string,
  targets: readonly string[],
  cwd = directory,
): Map<string, Set<string>> {
  const args = [oxlintBin, "--deny-warnings", "--format=json"];
  if (cwd !== directory) {
    args.push("-c", join(directory, ".oxlintrc.json"));
  }
  for (const target of targets) {
    args.push(relative(cwd, join(directory, target)));
  }
  const result = spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
  assert.ok(result.status === 0 || result.status === 1, result.stdout + result.stderr);
  const parsed: unknown = JSON.parse(result.stdout);
  assert.ok(isRecord(parsed) && Array.isArray(parsed["diagnostics"]));
  const diagnostics: readonly unknown[] = parsed["diagnostics"];
  const byFile = new Map<string, Set<string>>();
  for (const diagnostic of diagnostics) {
    assert.ok(isRecord(diagnostic));
    const { filename, code } = diagnostic;
    assert.ok(typeof filename === "string" && typeof code === "string");
    const normalized = relative(directory, resolve(cwd, filename)).replaceAll("\\", "/");
    const codes = byFile.get(normalized) ?? new Set<string>();
    codes.add(code);
    byFile.set(normalized, codes);
  }
  return byFile;
}

nodeTest(
  "native Oxlint blocks production and script imports from test/** across cwds while allowing test and non-test imports",
  (t) => {
    const directory = createLintProject(t);
    const restricted: Record<string, readonly [string, string]> = {
      "src/import-direct.ts": [
        'import { scenario } from "../test/support/scenarios.ts";\nexport const value: number = scenario;\n',
        "repo-policy(no-test-imports)",
      ],
      "src/import-traversal.ts": [
        'import { scenario } from "../src/../test/support/scenarios.ts";\nexport const value: number = scenario;\n',
        "repo-policy(no-test-imports)",
      ],
      "src/export-all.ts": [
        'export * from "../test/support/scenarios.ts";\n',
        "repo-policy(no-test-imports)",
      ],
      "src/export-named.ts": [
        'export { createRuntimeHarness } from "../test/support/runtime-harness.ts";\n',
        "repo-policy(no-test-imports)",
      ],
      "src/dynamic-import.ts": [
        'export const loaded: Promise<unknown> = import("../test/support/scenarios.ts");\n',
        "repo-policy(no-test-imports)",
      ],
      "src/dynamic-traversal.ts": [
        'export const loaded: Promise<unknown> = import("../src/../test/support/scenarios.ts");\n',
        "repo-policy(no-test-imports)",
      ],
      "scripts/script-import.ts": [
        'import { scenario } from "../test/support/scenarios.ts";\nexport const value: number = scenario;\n',
        "repo-policy(no-test-imports)",
      ],
      "extensions/entry-import.ts": [
        'import { scenario } from "../test/support/scenarios.ts";\nexport const value: number = scenario;\n',
        "repo-policy(no-test-imports)",
      ],
      "root-consumer.ts": [
        'import { scenario } from "./test/support/scenarios.ts";\nexport const value: number = scenario;\n',
        "repo-policy(no-test-imports)",
      ],
      "src/require-call.ts": [
        'export const loaded: unknown = require("../test/support/scenarios.ts");\n',
        "typescript(no-require-imports)",
      ],
      "src/import-equals.ts": [
        'import loaded = require("../test/support/scenarios.ts");\nexport { loaded };\n',
        "typescript(no-require-imports)",
      ],
      "src/test/nested-restricted.ts": [
        'import { scenario } from "../../test/support/scenarios.ts";\nexport const value: number = scenario;\n',
        "repo-policy(no-test-imports)",
      ],
    };
    const allowed: Record<string, string> = {
      "src/valid.ts": 'import { ok } from "./types.ts";\nexport const value: number = ok;\n',
      "src/nested-valid.ts":
        'import { nested } from "./test/fixture.ts";\nexport const value: number = nested;\n',
      "test/consumer.test.ts": [
        'import { scenario } from "../test/support/scenarios.ts";',
        'export * from "../test/support/scenarios.ts";',
        'export { createRuntimeHarness } from "../test/support/runtime-harness.ts";',
        'export const loaded: Promise<unknown> = import("../test/support/scenarios.ts");',
        "export const value: number = scenario;",
        "",
      ].join("\n"),
      "test/support/helper.ts":
        'import { scenario } from "./scenarios.ts";\nexport const value: number = scenario;\n',
    };

    const fixtureFiles: Record<string, string> = { ...allowed };
    for (const [file, [source]] of Object.entries(restricted)) {
      fixtureFiles[file] = source;
    }
    writeFiles(directory, fixtureFiles);

    const allTargets = [...Object.keys(restricted), ...Object.keys(allowed)];
    const defaultCwdResults = lintJson(directory, allTargets);
    for (const [file, [, expectedCode]] of Object.entries(restricted)) {
      assert.equal(defaultCwdResults.get(file)?.has(expectedCode), true, file);
    }
    for (const file of Object.keys(allowed)) {
      assert.equal(defaultCwdResults.get(file), undefined, file);
    }

    const subdirResults = lintJson(
      directory,
      ["src/import-direct.ts", "src/test/nested-restricted.ts", "src/nested-valid.ts"],
      join(directory, "src"),
    );
    assert.equal(
      subdirResults.get("src/import-direct.ts")?.has("repo-policy(no-test-imports)"),
      true,
    );
    assert.equal(
      subdirResults.get("src/test/nested-restricted.ts")?.has("repo-policy(no-test-imports)"),
      true,
    );
    assert.equal(subdirResults.get("src/nested-valid.ts"), undefined);

    const parentResults = lintJson(directory, ["src/import-direct.ts"], dirname(directory));
    assert.equal(
      parentResults.get("src/import-direct.ts")?.has("repo-policy(no-test-imports)"),
      true,
    );
  },
);
