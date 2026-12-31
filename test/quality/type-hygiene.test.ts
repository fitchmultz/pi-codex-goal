import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test as nodeTest } from "node:test";
import { isRecord } from "../../src/validation.ts";

const root = resolve(import.meta.dirname, "../..");
const oxlintBin = join(root, "node_modules/oxlint/bin/oxlint");
const testImports = "repo-policy(no-test-imports)";
const requireImports = "typescript(no-require-imports)";

function lint(directory: string, targets: readonly string[], cwd = directory) {
  const config = join(directory, ".oxlintrc.json");
  const paths = targets.map((target) => relative(cwd, join(directory, target)));
  const result = spawnSync(
    process.execPath,
    [oxlintBin, "--deny-warnings", "--format=json", "-c", config, ...paths],
    { cwd, encoding: "utf8" },
  );
  assert.ifError(result.error);
  assert.ok(result.status === 0 || result.status === 1, result.stdout + result.stderr);
  const parsed: unknown = JSON.parse(result.stdout);
  assert.ok(isRecord(parsed) && Array.isArray(parsed["diagnostics"]));
  const diagnostics = parsed["diagnostics"].map((diagnostic: unknown) => {
    assert.ok(isRecord(diagnostic));
    const { filename, code } = diagnostic;
    assert.ok(typeof filename === "string" && typeof code === "string");
    return { file: relative(directory, resolve(cwd, filename)).replaceAll("\\", "/"), code };
  });
  return Map.groupBy(diagnostics, (diagnostic) => diagnostic.file);
}

nodeTest("package and script source cannot import test support, regardless of lint cwd", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "goal-boundary-"));
  const directory = join(fixture.path, "repo");
  mkdirSync(join(directory, "scripts"), { recursive: true });
  symlinkSync(join(root, "node_modules"), join(fixture.path, "node_modules"), "junction");
  for (const file of [".oxlintrc.json", "scripts/oxlint-suppressions-plugin.mjs"]) {
    copyFileSync(join(root, file), join(directory, file));
  }
  writeFileSync(join(directory, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(
    join(directory, "tsconfig.json"),
    JSON.stringify({ extends: join(root, "tsconfig.json"), include: ["**/*.ts", "**/*.mjs"] }),
  );

  const imports = {
    "src/import-direct.ts": 'export { fixture } from "../test/support/fixture.ts";',
    "src/export-all.ts": 'export * from "../test/support/fixture.ts";',
    "src/dynamic-import.ts": 'export const loaded = import("../src/../test/support/fixture.ts");',
    "scripts/script-import.ts":
      'import { fixture } from "../test/support/fixture.ts";\nexport const value = fixture;',
    "extensions/entry-import.ts": 'export { fixture } from "../test/support/fixture.ts";',
    "root-consumer.ts": 'export { fixture } from "./test/support/fixture.ts";',
    "src/test/nested-restricted.ts": 'export { fixture } from "../../test/support/fixture.ts";',
  };
  const requires = {
    "src/require-call.ts": 'export const loaded: unknown = require("../test/support/fixture.ts");',
    "src/import-equals.ts":
      'import loaded = require("../test/support/fixture.ts");\nexport { loaded };',
  };
  const allowed = {
    "src/test/fixture.ts": "export const fixture = 1;",
    "src/nested-valid.ts": 'export { fixture } from "./test/fixture.ts";',
    "test/support/fixture.ts": "export const fixture = 1;",
    "test/support/consumer.ts": 'export { fixture } from "./fixture.ts";',
  };
  const sources = { ...imports, ...requires, ...allowed };
  for (const [file, source] of Object.entries(sources)) {
    const target = join(directory, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source + "\n");
  }

  const result = lint(directory, Object.keys(sources));
  for (const file of Object.keys(imports)) {
    assert.equal(
      result.get(file)?.some(({ code }) => code === testImports),
      true,
      file,
    );
  }
  for (const file of Object.keys(requires)) {
    assert.equal(
      result.get(file)?.some(({ code }) => code === requireImports),
      true,
      file,
    );
  }
  for (const file of Object.keys(allowed)) {
    assert.equal(result.get(file), undefined, file);
  }

  const restricted = "src/test/nested-restricted.ts";
  const valid = "src/nested-valid.ts";
  for (const cwd of [join(directory, "src"), fixture.path]) {
    const byFile = lint(directory, [restricted, valid], cwd);
    assert.equal(
      byFile.get(restricted)?.some(({ code }) => code === testImports),
      true,
      cwd,
    );
    assert.equal(byFile.get(valid), undefined, cwd);
  }
});
