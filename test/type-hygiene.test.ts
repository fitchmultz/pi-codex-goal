import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test as nodeTest, type TestContext } from "node:test";

const root = resolve(import.meta.dirname, "..");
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
  mkdirSync(join(directory, "src"), { recursive: true });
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
  mkdirSync(join(directory, "src/test"), { recursive: true });
  writeFileSync(join(directory, "src/test/fixture.ts"), "export const nested = 2;\n");
  writeFileSync(join(directory, "test/support/scenarios.ts"), "export const scenario = 1;\n");
  writeFileSync(
    join(directory, "test/support/runtime-harness.ts"),
    "export function createRuntimeHarness(): number {\n  return 1;\n}\n",
  );
  return directory;
}

function lintFile(
  directory: string,
  file: string,
  source?: string,
  cwd = directory,
): { status: number | null; output: string } {
  const target = join(directory, file);
  if (source !== undefined) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source);
  }
  const args = [oxlintBin, "--deny-warnings", "--format=default"];
  if (cwd !== directory) {
    args.push("-c", join(directory, ".oxlintrc.json"));
  }
  args.push(relative(cwd, target));
  const result = spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
  return { status: result.status, output: result.stdout + result.stderr };
}

nodeTest("maintained production sources pass native Oxlint import-boundary validation", () => {
  const result = spawnSync(
    process.execPath,
    [oxlintBin, "--deny-warnings", "--format=default", "src/goal-compaction.ts", "src/tools.ts"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

nodeTest(
  "native Oxlint blocks production and script imports from test/** while allowing test and non-test imports",
  (t) => {
    const directory = createLintProject(t);

    const restrictedCases: readonly [string, string, RegExp][] = [
      [
        "src/consumer.ts",
        'import { scenario } from "../test/support/scenarios.ts";\nexport const value: number = scenario;\n',
        /repo-policy\(no-test-imports\)/,
      ],
      [
        "src/consumer.ts",
        'import { scenario } from "../src/../test/support/scenarios.ts";\nexport const value: number = scenario;\n',
        /repo-policy\(no-test-imports\)/,
      ],
      [
        "src/consumer.ts",
        'export * from "../test/support/scenarios.ts";\n',
        /repo-policy\(no-test-imports\)/,
      ],
      [
        "src/consumer.ts",
        'export { createRuntimeHarness } from "../test/support/runtime-harness.ts";\n',
        /repo-policy\(no-test-imports\)/,
      ],
      [
        "src/consumer.ts",
        'export const loaded: Promise<unknown> = import("../test/support/scenarios.ts");\n',
        /repo-policy\(no-test-imports\)/,
      ],
      [
        "src/consumer.ts",
        'export const loaded: Promise<unknown> = import("../src/../test/support/scenarios.ts");\n',
        /repo-policy\(no-test-imports\)/,
      ],
      [
        "scripts/consumer.ts",
        'import { scenario } from "../test/support/scenarios.ts";\nexport const value: number = scenario;\n',
        /repo-policy\(no-test-imports\)/,
      ],
      [
        "consumer.ts",
        'import { scenario } from "./test/support/scenarios.ts";\nexport const value: number = scenario;\n',
        /repo-policy\(no-test-imports\)/,
      ],
      [
        "src/consumer.ts",
        'export const loaded: unknown = require("../test/support/scenarios.ts");\n',
        /typescript\(no-require-imports\)/,
      ],
      [
        "src/consumer.ts",
        'import loaded = require("../test/support/scenarios.ts");\nexport { loaded };\n',
        /typescript\(no-require-imports\)/,
      ],
    ];

    for (const [file, source, pattern] of restrictedCases) {
      const result = lintFile(directory, file, source);
      assert.equal(result.status, 1, `${file}: ${result.output}`);
      assert.match(result.output, pattern);
      rmSync(join(directory, file), { force: true });
    }

    const allowedCases: readonly [string, string][] = [
      ["src/valid.ts", 'import { ok } from "./types.ts";\nexport const value: number = ok;\n'],
      [
        "src/nested-valid.ts",
        'import { nested } from "./test/fixture.ts";\nexport const value: number = nested;\n',
      ],
      [
        "test/consumer.test.ts",
        [
          'import { scenario } from "../test/support/scenarios.ts";',
          'export * from "../test/support/scenarios.ts";',
          'export { createRuntimeHarness } from "../test/support/runtime-harness.ts";',
          'export const loaded: Promise<unknown> = import("../test/support/scenarios.ts");',
          "export const value: number = scenario;",
          "",
        ].join("\n"),
      ],
      [
        "test/support/helper.ts",
        'import { scenario } from "./scenarios.ts";\nexport const value: number = scenario;\n',
      ],
    ];

    for (const [file, source] of allowedCases) {
      const allowed = lintFile(directory, file, source);
      assert.equal(allowed.status, 0, `${file}: ${allowed.output}`);
    }

    const subdirRestricted = lintFile(
      directory,
      "src/consumer.ts",
      'import { scenario } from "../test/support/scenarios.ts";\nexport const value: number = scenario;\n',
      join(directory, "src"),
    );
    assert.equal(subdirRestricted.status, 1, subdirRestricted.output);
    assert.match(subdirRestricted.output, /repo-policy\(no-test-imports\)/);
    rmSync(join(directory, "src/consumer.ts"), { force: true });

    const nestedTestDirRestricted = lintFile(
      directory,
      "src/test/consumer.ts",
      'import { scenario } from "../../test/support/scenarios.ts";\nexport const value: number = scenario;\n',
      join(directory, "src"),
    );
    assert.equal(nestedTestDirRestricted.status, 1, nestedTestDirRestricted.output);
    assert.match(nestedTestDirRestricted.output, /repo-policy\(no-test-imports\)/);
    rmSync(join(directory, "src/test/consumer.ts"), { force: true });

    const parentCwdRestricted = lintFile(
      directory,
      "src/consumer.ts",
      'import { scenario } from "../test/support/scenarios.ts";\nexport const value: number = scenario;\n',
      dirname(directory),
    );
    assert.equal(parentCwdRestricted.status, 1, parentCwdRestricted.output);
    assert.match(parentCwdRestricted.output, /repo-policy\(no-test-imports\)/);
    rmSync(join(directory, "src/consumer.ts"), { force: true });

    const subdirAllowed = lintFile(
      directory,
      "src/nested-valid.ts",
      'import { nested } from "./test/fixture.ts";\nexport const value: number = nested;\n',
      join(directory, "src"),
    );
    assert.equal(subdirAllowed.status, 0, subdirAllowed.output);
  },
);
