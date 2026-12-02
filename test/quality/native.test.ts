import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test as nodeTest, type TestContext } from "node:test";
import { isRecord } from "../../src/validation.ts";

const root = resolve(import.meta.dirname, "../..");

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
    JSON.stringify({ extends: join(root, "tsconfig.json"), include: ["**/*.ts", "**/*.mjs"] }),
  );
  return directory;
}

function assertSelection(directory: string, files: string[]): void {
  const result = spawnSync(
    process.execPath,
    [join(root, "node_modules/oxlint/bin/oxlint"), "--debug=files", "."],
    { cwd: directory, encoding: "utf8" },
  );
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
  "native Node registration allowance retains all six declaration and ownership boundaries",
  (t) => {
    const directory = project(t);
    const sources = {
      "test/valid.test.ts":
        'import { test as nodeTest, describe } from "node:test";\nnodeTest("top", async () => { await Promise.resolve(); });\nawait describe("suite", () => { nodeTest("nested registration", async () => { await Promise.resolve(); }); });\n',
      "test/context.test.ts":
        'import { test as nodeTest } from "node:test";\nnodeTest("parent", (t) => { t.test("child", async () => { await Promise.resolve(); }); });\n',
      "test/local.test.ts":
        "function nodeTest(): Promise<void> { return Promise.resolve(); }\nnodeTest();\n",
      "test/wrong-origin.test.ts": 'import { nodeTest } from "./other.ts";\nnodeTest();\n',
      "test/other.ts": "export function nodeTest(): Promise<void> { return Promise.resolve(); }\n",
      "test/body.test.ts":
        'import { test as nodeTest } from "node:test"; function work(): Promise<void> { return Promise.resolve(); }\nnodeTest("body", () => { work(); });\n',
      "test/unrelated.test.ts":
        "export function work(): Promise<void> { return Promise.resolve(); }\nwork();\n",
    };
    for (const [file, source] of Object.entries(sources)) {
      mkdirSync(dirname(join(directory, file)), { recursive: true });
      writeFileSync(join(directory, file), source);
    }
    assertSelection(directory, ["scripts/oxlint-suppressions-plugin.mjs", ...Object.keys(sources)]);
    const compiler = spawnSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc")], {
      cwd: directory,
      encoding: "utf8",
    });
    assert.equal(compiler.status, 0, compiler.stdout + compiler.stderr);
    const result = spawnSync(
      process.execPath,
      [join(root, "node_modules/oxlint/bin/oxlint"), "--deny-warnings", "--format=json", "."],
      { cwd: directory, encoding: "utf8" },
    );
    assert.equal(result.status, 1, result.stdout + result.stderr);
    const report: unknown = JSON.parse(result.stdout);
    assert.ok(isRecord(report) && Array.isArray(report.diagnostics));
    const failures = new Set<string>();
    for (const diagnostic of report.diagnostics) {
      assert.ok(isRecord(diagnostic) && typeof diagnostic.filename === "string");
      assert.equal(diagnostic.code, "typescript(no-floating-promises)");
      assert.ok(Array.isArray(diagnostic.labels));
      const label: unknown = diagnostic.labels[0];
      assert.ok(isRecord(label) && isRecord(label.span));
      assert.equal(label.span.line, 2, diagnostic.filename);
      failures.add(diagnostic.filename.replaceAll("\\", "/"));
    }
    assert.equal(report.diagnostics.length, 5);
    assert.deepEqual([...failures].sort(), [
      "test/body.test.ts",
      "test/context.test.ts",
      "test/local.test.ts",
      "test/unrelated.test.ts",
      "test/wrong-origin.test.ts",
    ]);
  },
);

function lintSingleFile(
  directory: string,
  file: string,
  source: string,
): { status: number | null; output: string } {
  const fullPath = join(directory, file);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, source);
  const result = spawnSync(
    process.execPath,
    [join(root, "node_modules/oxlint/bin/oxlint"), "--deny-warnings", file],
    { cwd: directory, encoding: "utf8" },
  );
  return { status: result.status, output: result.stdout + result.stderr };
}

nodeTest(
  "native suppressions JS plugin rejects all inline lint directives and prevents self-suppression",
  (t) => {
    const directory = project(t);
    const valid = lintSingleFile(
      directory,
      "src/valid.ts",
      'export const example: string = "// oxlint-disable-next-line max-params -- QX-003: example";\n',
    );
    assert.equal(valid.status, 0, valid.output);

    const reportedCases = [
      "// eslint-disable-next-line no-debugger\nexport const value = 1;\n",
      "// oxlint-disable-next-line max-params -- QX-003: copied\nexport const value = 1;\n",
      "// oxlint-disable no-debugger\nexport const value = 1;\n",
      "// oxlint-enable no-debugger\nexport const value = 1;\n",
      "/* oxlint-disable-line no-debugger */ export const value = 1;\n",
    ];
    for (const source of reportedCases) {
      const result = lintSingleFile(directory, "src/reported.ts", source);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /repo-policy\(no-disables\)/);
      assert.match(result.output, /Inline lint directives are forbidden in this repository/);
    }

    const thrownCases: readonly [string, RegExp][] = [
      ["// oxlint-disable\nexport const value = 1;\n", /Blanket or self-targeted lint directive/],
      ["// eslint-disable\nexport const value = 1;\n", /Blanket or self-targeted lint directive/],
      [
        "// oxlint-disable-next-line\nexport const value = 1;\n",
        /Blanket or self-targeted lint directive/,
      ],
      [
        "// oxlint-disable-next-line repo-policy/no-disables\nexport const value = 1;\n",
        /Blanket or self-targeted lint directive/,
      ],
      [
        "// oxlint-disable-line repo-policy/no-disables\nexport const value = 1;\n",
        /Blanket or self-targeted lint directive/,
      ],
      [
        "// oxlint-disable-next-line repo-policy\nexport const value = 1;\n",
        /Blanket or self-targeted lint directive/,
      ],
      [
        "/* oxlint-disable-line no-debugger\n */\nexport const value = 1;\n",
        /oxlint-disable-line comment should not span multiple lines/,
      ],
    ];
    for (const [source, pattern] of thrownCases) {
      const result = lintSingleFile(directory, "src/thrown.ts", source);
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /Error running JS plugin/);
      assert.match(result.output, pattern);
    }
  },
);

nodeTest(
  "native typescript/ban-ts-comment enforces compiler escape policy across production and test-d files",
  (t) => {
    const directory = project(t);
    const tsCheck = lintSingleFile(
      directory,
      "src/checked.ts",
      "// @ts-check\nexport const value = 1;\n",
    );
    assert.equal(tsCheck.status, 0, tsCheck.output);

    const validTypeTest = lintSingleFile(
      directory,
      "test/contract.test-d.ts",
      "// @ts-expect-error numbers cannot satisfy strings\nexport const value: string = 1;\n",
    );
    assert.equal(validTypeTest.status, 0, validTypeTest.output);

    const shortTypeTest = lintSingleFile(
      directory,
      "test/short.test-d.ts",
      "// @ts-expect-error short\nexport const value: string = 1;\n",
    );
    assert.equal(shortTypeTest.status, 1, shortTypeTest.output);
    assert.match(shortTypeTest.output, /typescript\(ban-ts-comment\)/);

    for (const comment of [
      "@ts-ignore",
      "@ts-nocheck",
      "@ts-expect-error unsupported implementation escape",
    ]) {
      const result = lintSingleFile(
        directory,
        "src/escape.ts",
        `// ${comment}\nexport const value = 1;\n`,
      );
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /typescript\(ban-ts-comment\)/);
    }
  },
);

nodeTest(
  "native suppressions JS plugin rejects compiler escape comments in .mjs files while allowing @ts-check",
  (t) => {
    const directory = project(t);
    for (const source of [
      "// @ts-check\nexport const value = 1;\n",
      "// Mentions @ts-ignore in prose without creating a directive\nexport const value = 1;\n",
    ]) {
      const allowed = lintSingleFile(directory, "scripts/checked.mjs", source);
      assert.equal(allowed.status, 0, allowed.output);
    }

    for (const source of [
      "// @ts-ignore\nexport const value = 1;\n",
      "// @ts-ignore_suffix\nexport const value = 1;\n",
      "// @ts-ignore-foo\nexport const value = 1;\n",
      "// @ts-ignorefoo\nexport const value = 1;\n",
      "// @ts-nocheck\nexport const value = 1;\n",
      "// @ts-nocheck_suffix\nexport const value = 1;\n",
      "/// @ts-nocheck\nexport const value = 1;\n",
      "// @ts-expect-error unsupported implementation escape\nexport const value = 1;\n",
      "// @ts-expect-error_suffix\nexport const value = 1;\n",
      "/* @ts-ignore */\nexport const value = 1;\n",
      "/*\n * @ts-ignore\n */\nexport const value = 1;\n",
    ]) {
      const rejected = lintSingleFile(directory, "scripts/escape.mjs", source);
      assert.equal(rejected.status, 1, rejected.output);
      assert.match(rejected.output, /repo-policy\(no-disables\)/);
      assert.match(rejected.output, /TypeScript suppression comments/);
    }
  },
);
