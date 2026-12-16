import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test as nodeTest } from "node:test";
import { validateLintConfig } from "../../scripts/quality-policy.ts";
import { isRecord } from "../../src/validation.ts";

const root = resolve(import.meta.dirname, "../..");

function cloneLint(originalLint: string): Record<string, unknown> {
  const lint: unknown = JSON.parse(originalLint);
  assert.ok(isRecord(lint));
  return lint;
}

function assertLintRejected(mutated: Record<string, unknown>, expectedError: RegExp): void {
  assert.throws(() => validateLintConfig(mutated), expectedError);
}

nodeTest("validateLintConfig enforces root, override, plugin, and category floors", () => {
  const originalLint = readFileSync(join(root, ".oxlintrc.json"), "utf8");
  validateLintConfig(cloneLint(originalLint));

  const categoryDowngrade = cloneLint(originalLint);
  assert.ok(isRecord(categoryDowngrade.rules));
  categoryDowngrade.rules["use-isnan"] = "off";
  assertLintRejected(categoryDowngrade, /Oxlint policy downgrade in root rules: use-isnan/);

  const weakenedRootOption = cloneLint(originalLint);
  assert.ok(isRecord(weakenedRootOption.rules));
  const rootFloating = weakenedRootOption.rules["typescript/no-floating-promises"];
  assert.ok(Array.isArray(rootFloating) && isRecord(rootFloating[1]));
  rootFloating[1].ignoreVoid = true;
  assertLintRejected(
    weakenedRootOption,
    /Oxlint policy required options mismatch in root: typescript\/no-floating-promises/,
  );

  const stricterRootOptions = cloneLint(originalLint);
  assert.ok(isRecord(stricterRootOptions.rules));
  const strictBool = stricterRootOptions.rules["typescript/strict-boolean-expressions"];
  assert.ok(Array.isArray(strictBool) && isRecord(strictBool[1]));
  strictBool[1].allowNullableObject = false;
  const strictAny = stricterRootOptions.rules["typescript/no-explicit-any"];
  assert.ok(Array.isArray(strictAny) && isRecord(strictAny[1]));
  strictAny[1].fixToUnknown = true;
  const strictMisused = stricterRootOptions.rules["typescript/no-misused-promises"];
  assert.ok(Array.isArray(strictMisused) && isRecord(strictMisused[1]));
  strictMisused[1] = { checksConditionals: { flagUnions: "all" }, checksSpreads: true };
  stricterRootOptions.rules["typescript/return-await"] = ["error", "always"];
  stricterRootOptions.rules.complexity = ["error", { max: 8, variant: "modified" }];
  validateLintConfig(stricterRootOptions);

  const weakenedSpreads = cloneLint(originalLint);
  assert.ok(isRecord(weakenedSpreads.rules));
  const misused = weakenedSpreads.rules["typescript/no-misused-promises"];
  assert.ok(Array.isArray(misused) && isRecord(misused[1]));
  misused[1].checksSpreads = false;
  assertLintRejected(
    weakenedSpreads,
    /Oxlint policy required options mismatch in root: typescript\/no-misused-promises/,
  );

  const weakenedDuplicates = cloneLint(originalLint);
  assert.ok(isRecord(weakenedDuplicates.rules));
  const duplicates = weakenedDuplicates.rules["import/no-duplicates"];
  assert.ok(Array.isArray(duplicates) && isRecord(duplicates[1]));
  duplicates[1].considerQueryString = true;
  assertLintRejected(
    weakenedDuplicates,
    /Oxlint policy required options mismatch in root: import\/no-duplicates/,
  );

  const missingFloorOption = cloneLint(originalLint);
  assert.ok(isRecord(missingFloorOption.rules));
  const missingBoolFloor = missingFloorOption.rules["typescript/strict-boolean-expressions"];
  assert.ok(Array.isArray(missingBoolFloor) && isRecord(missingBoolFloor[1]));
  delete missingBoolFloor[1].allowAny;
  assertLintRejected(
    missingFloorOption,
    /Oxlint policy required options mismatch in root: typescript\/strict-boolean-expressions/,
  );

  const prodOverrideDisable = cloneLint(originalLint);
  assert.ok(Array.isArray(prodOverrideDisable.overrides));
  prodOverrideDisable.overrides.push({
    files: ["src/**/*.ts"],
    rules: { "typescript/no-explicit-any": "off", "max-lines": "off" },
  });
  assertLintRejected(
    prodOverrideDisable,
    /Oxlint policy requires error severity in override\[\d+\] \(src\/\*\*\/\*\.ts\): typescript\/no-explicit-any/,
  );

  const prodOverrideMaxLines = cloneLint(originalLint);
  assert.ok(Array.isArray(prodOverrideMaxLines.overrides));
  prodOverrideMaxLines.overrides.push({
    files: ["src/**/*.ts"],
    rules: { "max-lines": "off" },
  });
  assertLintRejected(
    prodOverrideMaxLines,
    /Oxlint policy floor violated in override\[\d+\] \(src\/\*\*\/\*\.ts\): max-lines/,
  );

  const weakenedTestOverride = cloneLint(originalLint);
  assert.ok(Array.isArray(weakenedTestOverride.overrides));
  const testOverride = weakenedTestOverride.overrides.find(
    (entry): entry is Record<string, unknown> =>
      isRecord(entry) && Array.isArray(entry.files) && entry.files.includes("test/**/*.test.ts"),
  );
  assert.ok(testOverride !== undefined && isRecord(testOverride.rules));
  const testFloating = testOverride.rules["typescript/no-floating-promises"];
  assert.ok(Array.isArray(testFloating) && isRecord(testFloating[1]));
  testFloating[1].ignoreVoid = true;
  assertLintRejected(
    weakenedTestOverride,
    /Oxlint policy weakened in override\[\d+\] \(test\/\*\*\/\*\.test\.ts\): typescript\/no-floating-promises/,
  );

  const testOverrideDisable = cloneLint(originalLint);
  assert.ok(Array.isArray(testOverrideDisable.overrides));
  testOverrideDisable.overrides.push({
    files: ["test/**/*.test.ts"],
    rules: { "typescript/no-explicit-any": "off" },
  });
  assertLintRejected(
    testOverrideDisable,
    /Oxlint policy requires error severity in override\[\d+\] \(test\/\*\*\/\*\.test\.ts\): typescript\/no-explicit-any/,
  );

  const overrideCategoryDowngrade = cloneLint(originalLint);
  assert.ok(Array.isArray(overrideCategoryDowngrade.overrides));
  overrideCategoryDowngrade.overrides.push({
    files: ["src/**/*.ts"],
    categories: { correctness: "off" },
  });
  assertLintRejected(
    overrideCategoryDowngrade,
    /Oxlint category downgraded in override\[\d+\] \(src\/\*\*\/\*\.ts\): correctness/,
  );

  const missingJsPlugin = cloneLint(originalLint);
  missingJsPlugin.jsPlugins = [];
  assertLintRejected(
    missingJsPlugin,
    /Oxlint policy missing jsPlugin: \.\/scripts\/oxlint-suppressions-plugin\.mjs/,
  );

  for (const ruleName of [
    "repo-policy/no-disables",
    "typescript/no-require-imports",
    "repo-policy/no-test-imports",
  ]) {
    const disabledRoot = cloneLint(originalLint);
    assert.ok(isRecord(disabledRoot.rules));
    disabledRoot.rules[ruleName] = "off";
    assertLintRejected(
      disabledRoot,
      new RegExp(`Oxlint policy downgrade in root rules: ${ruleName.replace("/", "\\/")}`),
    );

    const scopeGlob =
      ruleName === "typescript/no-require-imports" ? "test/**/*.test.ts" : "src/**/*.ts";
    const disabledOverride = cloneLint(originalLint);
    assert.ok(Array.isArray(disabledOverride.overrides));
    disabledOverride.overrides.push({
      files: [scopeGlob],
      rules: { [ruleName]: "off" },
    });
    assertLintRejected(
      disabledOverride,
      new RegExp(
        `Oxlint policy requires error severity in override\\[\\d+\\].*: ${ruleName.replace("/", "\\/")}`,
      ),
    );
  }
});

nodeTest(
  "the policy CLI gate verifies source discovery and rejects omitted compiler inputs or strictness relaxations",
  (t) => {
    const scratch = mkdtempSync(join(tmpdir(), "goal-policy-"));
    const directory = join(scratch, "linked");
    const source = join(scratch, "source");
    mkdirSync(source);
    symlinkSync(source, directory, "junction");
    t.after(() => {
      rmSync(scratch, { recursive: true, force: true });
    });
    const inventory = spawnSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(inventory.status, 0, inventory.stderr);
    for (const file of new Set(inventory.stdout.split("\0"))) {
      if (file.length > 0 && existsSync(join(root, file))) {
        mkdirSync(dirname(join(directory, file)), { recursive: true });
        copyFileSync(join(root, file), join(directory, file));
      }
    }
    symlinkSync(join(root, "node_modules"), join(directory, "node_modules"), "junction");
    const initialized = spawnSync("git", ["init", "--quiet"], { cwd: directory, encoding: "utf8" });
    assert.equal(initialized.status, 0, initialized.stderr);
    const run = () =>
      spawnSync(process.execPath, [join(directory, "scripts/quality-policy.ts")], {
        cwd: directory,
        env: { ...process.env, PWD: directory },
        encoding: "utf8",
      });

    writeFileSync(join(directory, "coverage-probe.ts"), "export const covered = true;\n");
    const discovered = run();
    assert.equal(discovered.status, 0, discovered.stdout + discovered.stderr);

    const compilerPath = join(directory, "tsconfig.json");
    const compiler: unknown = JSON.parse(readFileSync(compilerPath, "utf8"));
    assert.ok(isRecord(compiler));
    compiler.exclude = ["coverage-probe.ts"];
    writeFileSync(compilerPath, JSON.stringify(compiler));
    const omitted = run();
    assert.equal(omitted.status, 1, omitted.stdout + omitted.stderr);
    assert.match(omitted.stderr, /Unowned compiler source: coverage-probe.ts/);

    delete compiler.exclude;
    assert.ok(isRecord(compiler.compilerOptions));
    compiler.compilerOptions.strictBuiltinIteratorReturn = false;
    writeFileSync(compilerPath, JSON.stringify(compiler));
    const relaxed = run();
    assert.equal(relaxed.status, 1, relaxed.stdout + relaxed.stderr);
    assert.match(relaxed.stderr, /Compiler strict-family relaxation: strictBuiltinIteratorReturn/);
  },
);
