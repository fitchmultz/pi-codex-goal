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
    JSON.stringify({ extends: join(root, "tsconfig.json"), include: ["**/*.ts", "**/*.mjs"] }),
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
  assert.ok(isRecord(report) && Array.isArray(report.diagnostics));
  return report.diagnostics.map((diagnostic) => {
    assert.ok(
      isRecord(diagnostic) &&
        typeof diagnostic.filename === "string" &&
        typeof diagnostic.message === "string",
    );
    const code = typeof diagnostic.code === "string" ? diagnostic.code : "";
    const label: unknown = Array.isArray(diagnostic.labels) ? diagnostic.labels[0] : undefined;
    const span: unknown = isRecord(label) ? label.span : undefined;
    const line = isRecord(span) && typeof span.line === "number" ? span.line : undefined;
    return {
      filename: diagnostic.filename.replaceAll("\\", "/"),
      code,
      message: diagnostic.message,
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
    writeFixtures(directory, sources);
    assertSelection(directory, ["scripts/oxlint-suppressions-plugin.mjs", ...Object.keys(sources)]);
    const compiler = spawnSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc")], {
      cwd: directory,
      encoding: "utf8",
    });
    assert.equal(compiler.status, 0, compiler.stdout + compiler.stderr);
    const diagnostics = lintJson(directory);
    assert.equal(diagnostics.length, 5);
    for (const diagnostic of diagnostics) {
      assert.equal(diagnostic.code, "typescript(no-floating-promises)");
      assert.equal(diagnostic.line, 2, diagnostic.filename);
    }
    assert.deepEqual(diagnostics.map((d) => d.filename).sort(), [
      "test/body.test.ts",
      "test/context.test.ts",
      "test/local.test.ts",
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
      "// oxlint-disable no-debugger\nexport const value = 1;\n",
      "// oxlint-enable no-debugger\nexport const value = 1;\n",
      "/* oxlint-disable-line no-debugger */ export const value = 1;\n",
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
        "// oxlint-disable-next-line repo-policy\nexport const value = 1;\n",
        /Blanket or self-targeted lint directive/,
      ],
      [
        "/* oxlint-disable-line no-debugger\n */\nexport const value = 1;\n",
        /oxlint-disable-line comment should not span multiple lines/,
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
  "native typescript/ban-ts-comment enforces compiler escape policy across production and test-d files",
  (t) => {
    const directory = project(t);
    writeFixtures(directory, {
      "src/checked.ts": "// @ts-check\nexport const value = 1;\n",
      "test/contract.test-d.ts":
        "// @ts-expect-error numbers cannot satisfy strings\nexport const value: string = 1;\n",
      "test/short.test-d.ts": "// @ts-expect-error short\nexport const value: string = 1;\n",
      "src/escape-0.ts": "// @ts-ignore\nexport const value = 1;\n",
      "src/escape-1.ts": "// @ts-nocheck\nexport const value = 1;\n",
      "src/escape-2.ts":
        "// @ts-expect-error unsupported implementation escape\nexport const value = 1;\n",
    });

    const diagnostics = lintJson(directory).filter((d) => d.code === "typescript(ban-ts-comment)");
    assert.deepEqual(diagnostics.map((d) => d.filename).sort(), [
      "src/escape-0.ts",
      "src/escape-1.ts",
      "src/escape-2.ts",
      "test/short.test-d.ts",
    ]);
  },
);

nodeTest(
  "native suppressions JS plugin rejects compiler escape comments in .mjs files while allowing @ts-check",
  (t) => {
    const directory = project(t);
    const rejected = [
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
    ];
    const sources: Record<string, string> = {
      "scripts/allowed-check.mjs": "// @ts-check\nexport const value = 1;\n",
      "scripts/allowed-prose.mjs":
        "// Mentions @ts-ignore in prose without creating a directive\nexport const value = 1;\n",
    };
    for (const [index, source] of rejected.entries()) {
      sources[`scripts/escape-${index}.mjs`] = source;
    }
    writeFixtures(directory, sources);

    const diagnostics = lintJson(directory, "scripts").filter(
      (d) => d.code === "repo-policy(no-disables)",
    );
    assert.equal(diagnostics.length, rejected.length);
    for (const diagnostic of diagnostics) {
      assert.match(diagnostic.message, /TypeScript suppression comments/);
    }
    assert.deepEqual(
      diagnostics.map((d) => d.filename).sort(),
      rejected.map((_, index) => `scripts/escape-${index}.mjs`).sort(),
    );
  },
);
