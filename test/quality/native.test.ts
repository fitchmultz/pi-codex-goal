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
import { dirname, join, resolve } from "node:path";
import { test as nodeTest, type TestContext } from "node:test";
import { isRecord } from "../../src/validation.ts";

const root = resolve(import.meta.dirname, "../..");
const oxlintBin = join(root, "node_modules/oxlint/bin/oxlint");

function project(t: TestContext): string {
  const fixture = mkdtempDisposableSync(join(tmpdir(), "goal-quality-"));
  t.after(() => {
    fixture.remove();
  });
  const directory = fixture.path;
  symlinkSync(join(root, "node_modules"), join(directory, "node_modules"), "junction");
  mkdirSync(join(directory, "scripts"), { recursive: true });
  copyFileSync(
    join(root, "scripts/oxlint-suppressions-plugin.mjs"),
    join(directory, "scripts/oxlint-suppressions-plugin.mjs"),
  );
  copyFileSync(join(root, ".oxlintrc.json"), join(directory, ".oxlintrc.json"));
  copyFileSync(join(root, ".gitignore"), join(directory, ".gitignore"));
  writeFileSync(join(directory, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(
    join(directory, "tsconfig.json"),
    JSON.stringify({ extends: join(root, "tsconfig.json"), include: ["**/*"] }),
  );
  return directory;
}

function writeFixtures(directory: string, sources: Readonly<Record<string, string>>): void {
  for (const [file, source] of Object.entries(sources)) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    writeFileSync(join(directory, file), source);
  }
}

function lintJson(
  directory: string,
  target = ".",
): { filename: string; code: string | undefined; message: string }[] {
  const result = spawnSync(
    process.execPath,
    [oxlintBin, "--deny-warnings", "--format=json", target],
    { cwd: directory, encoding: "utf8" },
  );
  assert.ifError(result.error);
  assert.ok(result.status === 0 || result.status === 1, result.stdout + result.stderr);
  const report: unknown = JSON.parse(result.stdout);
  assert.ok(isRecord(report) && Array.isArray(report["diagnostics"]));
  return report["diagnostics"].map((diagnostic: unknown) => {
    assert.ok(isRecord(diagnostic));
    const { filename, message, code } = diagnostic;
    assert.ok(typeof filename === "string" && typeof message === "string");
    return {
      filename: filename.replaceAll("\\", "/"),
      code: typeof code === "string" ? code : undefined,
      message,
    };
  });
}

nodeTest(
  "native Node registration allowance stays within collected tests and excludes nested subtests",
  (t) => {
    const directory = project(t);
    const sources = {
      "test/valid.test.ts":
        'import { test as nodeTest } from "node:test";\nnodeTest("top", async () => { await Promise.resolve(); });\n',
      "test/context.test.ts":
        'import { test as nodeTest } from "node:test";\nnodeTest("parent", (t) => { t.test("child", async () => { await Promise.resolve(); }); });\n',
      "test/quality/valid.test.ts":
        'import { test as nodeTest } from "node:test";\nnodeTest("top", async () => { await Promise.resolve(); });\n',
      "test/quality/context.test.ts":
        'import { test as nodeTest } from "node:test";\nnodeTest("parent", (t) => { t.test("child", async () => { await Promise.resolve(); }); });\n',
      "test/local.test.ts":
        "function nodeTest(): Promise<void> { return Promise.resolve(); }\nnodeTest();\n",
      "test/wrong-origin.test.ts": 'import { nodeTest } from "./other.ts";\nnodeTest();\n',
      "test/other.ts": "export function nodeTest(): Promise<void> { return Promise.resolve(); }\n",
      "test/body.test.ts":
        'import { test as nodeTest } from "node:test"; function work(): Promise<void> { return Promise.resolve(); }\nnodeTest("body", () => { work(); });\n',
      "test/unrelated.test.ts":
        "export function work(): Promise<void> { return Promise.resolve(); }\nwork();\n",
      "test/support/outside.ts":
        'import { test as nodeTest } from "node:test";\nnodeTest("helper", () => Promise.resolve());\n',
    };
    writeFixtures(directory, sources);
    const diagnostics = lintJson(directory);
    for (const diagnostic of diagnostics) {
      assert.equal(diagnostic.code, "typescript(no-floating-promises)");
    }
    assert.deepEqual(diagnostics.map((d) => d.filename).sort(), [
      "test/body.test.ts",
      "test/context.test.ts",
      "test/local.test.ts",
      "test/quality/context.test.ts",
      "test/support/outside.ts",
      "test/unrelated.test.ts",
      "test/wrong-origin.test.ts",
    ]);
  },
);

nodeTest(
  "native suppressions JS plugin rejects all inline lint directives and prevents self-suppression",
  (t) => {
    const directory = project(t);
    const reportedCases = [
      "// eslint-disable-next-line no-debugger\nexport const value = 1;\n",
      "// oxlint-disable-next-line max-params -- Fixture explanation\nexport const value = 1;\n",
      "// oxlint-disable-next-line typescript/ban-ts-comment\n// @ts-ignore\nexport const value = 1;\n",
      "// oxlint-disable no-debugger\nexport const value = 1;\n",
      "// oxlint-enable no-debugger\nexport const value = 1;\n",
      "/* oxlint-disable-line no-debugger */ export const value = 1;\n",
    ];
    const sources: Record<string, string> = {
      "src/valid.ts": 'export const example: string = "// oxlint-disable-next-line max-params";\n',
    };
    for (const [index, source] of reportedCases.entries()) {
      sources[`src/reported-${index}.ts`] = source;
    }
    writeFixtures(directory, sources);

    const diagnostics = lintJson(directory, "src");
    const disableDiagnostics = diagnostics.filter((d) => d.code === "repo-policy(no-disables)");
    assert.equal(disableDiagnostics.length, reportedCases.length);
    for (const diagnostic of disableDiagnostics) {
      assert.match(diagnostic.message, /Inline lint directives are forbidden in this repository/);
    }
    assert.equal(
      diagnostics.some((d) => d.filename === "src/valid.ts"),
      false,
    );

    const { GITHUB_ACTIONS: _githubActions, ...oxlintEnv } = process.env;
    for (const source of [
      "// oxlint-disable\nexport const value = 1;\n",
      "debugger; // oxlint-disable-line no-debugger repo-policy/no-disables\n",
      "// oxlint-disable-next-line repo-policy\nexport const value = 1;\n",
    ]) {
      writeFileSync(join(directory, "src/thrown.ts"), source);
      const result = spawnSync(
        process.execPath,
        [oxlintBin, "--deny-warnings", "--format=default", "src/thrown.ts"],
        {
          cwd: directory,
          env: oxlintEnv,
          encoding: "utf8",
        },
      );
      assert.ifError(result.error);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout + result.stderr, /Blanket or self-targeted lint directive/);
    }
  },
);

nodeTest(
  "native suppressions JS plugin rejects compiler escape comments while allowing @ts-check",
  (t) => {
    const directory = project(t);
    const pluginCode = "repo-policy(no-disables)";
    const nativeCode = "typescript(ban-ts-comment)";
    const rejected: Record<string, readonly [string, string]> = {
      "scripts/escape.js": ["// @ts-ignore_suffix", pluginCode],
      "scripts/escape.jsx": ["// @ts-expect-error unsupported implementation escape", pluginCode],
      "scripts/escape.mjs": ["/*\n * @ts-ignore\n */", pluginCode],
      "scripts/escape.cjs": ["// @ts-nocheck", pluginCode],
      "scripts/mixed-case.ts": ["// @TS-NOCHECK", pluginCode],
      "scripts/triple-slash.ts": ["///\t@ts-nocheck", pluginCode],
      "scripts/line-bom.ts": ["// \uFEFF@ts-ignore", pluginCode],
      "scripts/triple-slash-bom.ts": ["/// \uFEFF@ts-ignore", pluginCode],
      "scripts/block-bom.ts": ["/*\r\n * \uFEFF@ts-ignore */", pluginCode],
      "scripts/block-line-separator.ts": ["/* first\u2028 @ts-ignore */", pluginCode],
      "scripts/block-paragraph-separator.ts": ["/* first\u2029 * @ts-expect-error */", pluginCode],
      "scripts/line-expect-bom.ts": ["// \uFEFF@ts-expect-error", pluginCode],
      "scripts/native-pragma.ts": ["// @ts-nocheck", nativeCode],
      "scripts/native-ignore.ts": ["// @ts-ignore", nativeCode],
      "scripts/native-expect.ts": ["// @ts-expect-error", nativeCode],
      "test/missing-reason.test-d.ts": ["// @ts-expect-error", nativeCode],
      "test/ts-ignore.test-d.ts": [
        "// @ts-ignore: A descriptive but disallowed reason.",
        nativeCode,
      ],
      "test/file-bom.spec-d.mts": ["/*\n * \uFEFF@ts-expect-error */", pluginCode],
      "test/block-line-separator.test-d.ts": ["/* first\u2028 @ts-expect-error */", pluginCode],
    };
    const allowed = {
      "scripts/allowed-check.mjs": "// @ts-check\nexport const value = 1;\n",
      "scripts/allowed-prose.mjs":
        "// Mentions @ts-ignore in prose without creating a directive\nexport const value = 1;\n",
      "scripts/allowed-block.ts":
        "/* first\u2029 Mentions @ts-ignore in prose */\nexport const value = 1;\n",
      "scripts/allowed-string.ts": 'export const example = "// @ts-ignore";\n',
      "scripts/allowed-late.ts": "export const value = 1;\n// @TS-NOCHECK\n",
      "test/example.test-d.ts":
        '// @ts-expect-error: A string cannot be assigned to a number.\nexport const value: number = "wrong type";\n',
      "test/example.spec-d.mts":
        '/* @ts-expect-error: A string cannot be assigned to a number. */\nexport const value: number = "wrong type";\n',
    };
    const sources: Record<string, string> = { ...allowed };
    for (const [file, [comment]] of Object.entries(rejected)) {
      const declaration = file.endsWith(".cjs") ? "module.exports = 1;" : "export const value = 1;";
      sources[file] = `${comment}\n${declaration}\n`;
    }
    writeFixtures(directory, sources);

    const commentCodes = new Set<string | undefined>([pluginCode, nativeCode]);
    const diagnostics = Map.groupBy(
      lintJson(directory).filter((diagnostic) => commentCodes.has(diagnostic.code)),
      (diagnostic) => diagnostic.filename,
    );
    for (const [file, [, expectedCode]] of Object.entries(rejected)) {
      const codes = diagnostics.get(file)?.map((diagnostic) => diagnostic.code);
      assert.deepEqual(codes, [expectedCode], file);
    }
    assert.deepEqual([...diagnostics.keys()].sort(), Object.keys(rejected).sort());
  },
);
