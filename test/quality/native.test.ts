import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test as nodeTest, type TestContext } from "node:test";
import { isRecord } from "../../src/validation.ts";

const root = resolve(import.meta.dirname, "../..");
const oxlintBin = join(root, "node_modules/oxlint/bin/oxlint");

function project(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "goal-quality-"));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
  });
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
): { filename: string; code: string; message: string; line: number | undefined }[] {
  const result = spawnSync(
    process.execPath,
    [oxlintBin, "--deny-warnings", "--format=json", target],
    { cwd: directory, encoding: "utf8" },
  );
  assert.ok(result.status === 0 || result.status === 1, result.stdout + result.stderr);
  const report: unknown = JSON.parse(result.stdout);
  assert.ok(isRecord(report) && Array.isArray(report["diagnostics"]));
  return report["diagnostics"].map((diagnostic: unknown) => {
    assert.ok(isRecord(diagnostic));
    const { filename, message, code, labels } = diagnostic;
    assert.ok(typeof filename === "string" && typeof message === "string");
    const label: unknown = Array.isArray(labels) ? labels[0] : undefined;
    const span: unknown = isRecord(label) ? label["span"] : undefined;
    const line = isRecord(span) && typeof span["line"] === "number" ? span["line"] : undefined;
    return {
      filename: filename.replaceAll("\\", "/"),
      code: typeof code === "string" ? code : "",
      message,
      line,
    };
  });
}

function assertSelection(directory: string, files: string[]): void {
  const result = spawnSync(process.execPath, [oxlintBin, "--debug=files", "."], {
    cwd: directory,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    result.stdout
      .trim()
      .split(/\r?\n/)
      .map((file) => file.replaceAll("\\", "/"))
      .sort(),
    files.toSorted(),
  );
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
    assertSelection(directory, ["scripts/oxlint-suppressions-plugin.mjs", ...Object.keys(sources)]);
    const compiler = spawnSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc")], {
      cwd: directory,
      encoding: "utf8",
    });
    assert.equal(compiler.status, 0, compiler.stdout + compiler.stderr);
    const diagnostics = lintJson(directory);
    assert.equal(diagnostics.length, 7);
    for (const diagnostic of diagnostics) {
      assert.equal(diagnostic.code, "typescript(no-floating-promises)");
      assert.equal(diagnostic.line, 2, diagnostic.filename);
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
      "// oxlint-disable-next-line max-params -- QX-003: copied\nexport const value = 1;\n",
      "// oxlint-disable-next-line typescript/ban-ts-comment\n// @ts-ignore\nexport const value = 1;\n",
      "// oxlint-disable no-debugger\nexport const value = 1;\n",
      "// oxlint-enable no-debugger\nexport const value = 1;\n",
      "/* oxlint-disable-line no-debugger */ export const value = 1;\n",
      "/* oxlint-disable-line no-debugger\n */\nexport const value = 1;\n",
    ];
    const sources: Record<string, string> = {
      "src/valid.ts":
        'export const example: string = "// oxlint-disable-next-line max-params -- QX-003: example";\n',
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

    const thrownCases: readonly [string, RegExp][] = [
      ["// oxlint-disable\nexport const value = 1;\n", /Blanket or self-targeted lint directive/],
      [
        "// oxlint-disable-next-line\nexport const value = 1;\n",
        /Blanket or self-targeted lint directive/,
      ],
      [
        "// oxlint-disable-next-line repo-policy/no-disables\nexport const value = 1;\n",
        /Blanket or self-targeted lint directive/,
      ],
      [
        "debugger; // oxlint-disable-line no-debugger repo-policy/no-disables\n",
        /Blanket or self-targeted lint directive/,
      ],
      [
        "// oxlint-disable-next-line repo-policy\nexport const value = 1;\n",
        /Blanket or self-targeted lint directive/,
      ],
    ];
    for (const [source, pattern] of thrownCases) {
      const thrownPath = join(directory, "src/thrown.ts");
      writeFileSync(thrownPath, source);
      const { GITHUB_ACTIONS: _githubActions, ...oxlintEnv } = process.env;
      const result = spawnSync(
        process.execPath,
        [oxlintBin, "--deny-warnings", "--format=default", "src/thrown.ts"],
        {
          cwd: directory,
          env: oxlintEnv,
          encoding: "utf8",
        },
      );
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout + result.stderr, /Error running JS plugin/);
      assert.match(result.stdout + result.stderr, pattern);
    }
  },
);

nodeTest(
  "native suppressions JS plugin rejects compiler escape comments while allowing @ts-check",
  (t) => {
    const directory = project(t);
    const jsEscapes = [
      "// @ts-ignore",
      "// @ts-ignore_suffix",
      "// @ts-ignore-foo",
      "// @ts-ignorefoo",
      "// @TS-NOCHECK",
      "// @ts-nocheck",
      "// @ts-nocheck_suffix",
      "///\t@ts-nocheck",
      "// @ts-expect-error unsupported implementation escape",
      "// @ts-expect-error_suffix",
      "/* @ts-ignore */",
      "/*\n * @ts-ignore\n */",
    ];
    const pluginCode = "repo-policy(no-disables)";
    const nativeCode = "typescript(ban-ts-comment)";
    const rejected: Record<string, readonly [string, string]> = {
      "scripts/mixed-case.ts": ["// @TS-NOCHECK", pluginCode],
      "scripts/triple-slash.ts": ["///\t@ts-nocheck", pluginCode],
      "scripts/line-bom.ts": ["// \uFEFF@ts-ignore", pluginCode],
      "scripts/triple-slash-bom.ts": ["/// \uFEFF@ts-ignore", pluginCode],
      "scripts/block-bom.ts": ["/*\r\n * @ts-ignore\r\n * \uFEFF@ts-ignore */", pluginCode],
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
      "scripts/allowed-case.ts": "// @TS-IGNORE\n// @TS-EXPECT-ERROR\nexport const value = 1;\n",
      "scripts/allowed-late.ts": "export const value = 1;\n// @TS-NOCHECK\n",
      "test/example.test-d.ts":
        '// @ts-expect-error: A string cannot be assigned to a number.\nexport const value: number = "wrong type";\n',
      "test/example.spec-d.mts":
        '/* @ts-expect-error: A string cannot be assigned to a number. */\nexport const value: number = "wrong type";\n',
    };
    for (const extension of ["js", "jsx", "mjs", "cjs"]) {
      for (const [index, comment] of jsEscapes.entries()) {
        rejected[`scripts/escape-${index}.${extension}`] = [comment, pluginCode];
      }
    }
    const sources: Record<string, string> = { ...allowed };
    for (const [file, [comment]] of Object.entries(rejected)) {
      const declaration = file.endsWith(".cjs") ? "module.exports = 1;" : "export const value = 1;";
      sources[file] = `${comment}\n${declaration}\n`;
    }
    writeFixtures(directory, sources);
    assertSelection(directory, ["scripts/oxlint-suppressions-plugin.mjs", ...Object.keys(sources)]);

    const commentCodes = new Set([pluginCode, nativeCode]);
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
