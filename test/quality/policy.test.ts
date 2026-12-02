import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  copyFileSync,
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
import { isRecord } from "../../src/validation.ts";

const root = resolve(import.meta.dirname, "../..");

function cloneLint(originalLint: string): Record<string, unknown> {
  const lint: unknown = JSON.parse(originalLint);
  assert.ok(isRecord(lint));
  return lint;
}

function assertLintFails(
  run: () => { status: number | null; stdout: string; stderr: string },
  lintPath: string,
  originalLint: string,
  mutated: Record<string, unknown>,
  expectedError: RegExp,
): void {
  writeFileSync(lintPath, JSON.stringify(mutated));
  try {
    const result = run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, expectedError);
  } finally {
    writeFileSync(lintPath, originalLint);
  }
}

nodeTest(
  "the actual policy gate rejects category downgrades, omitted compiler inputs, and strictness relaxations",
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
    const valid = run();
    assert.equal(valid.status, 0, valid.stdout + valid.stderr);

    const lintPath = join(directory, ".oxlintrc.json");
    const originalLint = readFileSync(lintPath, "utf8");

    const categoryDowngrade = cloneLint(originalLint);
    assert.ok(isRecord(categoryDowngrade.rules));
    categoryDowngrade.rules["use-isnan"] = "off";
    assertLintFails(
      run,
      lintPath,
      originalLint,
      categoryDowngrade,
      /Oxlint policy downgrade in root rules: use-isnan/,
    );

    const weakenedRootOption = cloneLint(originalLint);
    assert.ok(isRecord(weakenedRootOption.rules));
    const rootFloating = weakenedRootOption.rules["typescript/no-floating-promises"];
    assert.ok(Array.isArray(rootFloating) && isRecord(rootFloating[1]));
    rootFloating[1].ignoreVoid = true;
    assertLintFails(
      run,
      lintPath,
      originalLint,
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
    writeFileSync(lintPath, JSON.stringify(stricterRootOptions));
    try {
      const stricterResult = run();
      assert.equal(stricterResult.status, 0, stricterResult.stdout + stricterResult.stderr);
    } finally {
      writeFileSync(lintPath, originalLint);
    }

    const weakenedSpreads = cloneLint(originalLint);
    assert.ok(isRecord(weakenedSpreads.rules));
    const misused = weakenedSpreads.rules["typescript/no-misused-promises"];
    assert.ok(Array.isArray(misused) && isRecord(misused[1]));
    misused[1].checksSpreads = false;
    assertLintFails(
      run,
      lintPath,
      originalLint,
      weakenedSpreads,
      /Oxlint policy required options mismatch in root: typescript\/no-misused-promises/,
    );

    const weakenedDuplicates = cloneLint(originalLint);
    assert.ok(isRecord(weakenedDuplicates.rules));
    const duplicates = weakenedDuplicates.rules["import/no-duplicates"];
    assert.ok(Array.isArray(duplicates) && isRecord(duplicates[1]));
    duplicates[1].considerQueryString = true;
    assertLintFails(
      run,
      lintPath,
      originalLint,
      weakenedDuplicates,
      /Oxlint policy required options mismatch in root: import\/no-duplicates/,
    );

    const missingFloorOption = cloneLint(originalLint);
    assert.ok(isRecord(missingFloorOption.rules));
    const missingBoolFloor = missingFloorOption.rules["typescript/strict-boolean-expressions"];
    assert.ok(Array.isArray(missingBoolFloor) && isRecord(missingBoolFloor[1]));
    delete missingBoolFloor[1].allowAny;
    assertLintFails(
      run,
      lintPath,
      originalLint,
      missingFloorOption,
      /Oxlint policy required options mismatch in root: typescript\/strict-boolean-expressions/,
    );

    const prodOverrideDisable = cloneLint(originalLint);
    assert.ok(Array.isArray(prodOverrideDisable.overrides));
    prodOverrideDisable.overrides.push({
      files: ["src/**/*.ts"],
      rules: { "typescript/no-explicit-any": "off", "max-lines": "off" },
    });
    assertLintFails(
      run,
      lintPath,
      originalLint,
      prodOverrideDisable,
      /Oxlint policy requires error severity in override\[\d+\] \(src\/\*\*\/\*\.ts\): typescript\/no-explicit-any/,
    );

    const prodOverrideMaxLines = cloneLint(originalLint);
    assert.ok(Array.isArray(prodOverrideMaxLines.overrides));
    prodOverrideMaxLines.overrides.push({
      files: ["src/**/*.ts"],
      rules: { "max-lines": "off" },
    });
    assertLintFails(
      run,
      lintPath,
      originalLint,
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
    assertLintFails(
      run,
      lintPath,
      originalLint,
      weakenedTestOverride,
      /Oxlint policy weakened in override\[\d+\] \(test\/\*\*\/\*\.test\.ts\): typescript\/no-floating-promises/,
    );

    const testOverrideDisable = cloneLint(originalLint);
    assert.ok(Array.isArray(testOverrideDisable.overrides));
    testOverrideDisable.overrides.push({
      files: ["test/**/*.test.ts"],
      rules: { "typescript/no-explicit-any": "off" },
    });
    assertLintFails(
      run,
      lintPath,
      originalLint,
      testOverrideDisable,
      /Oxlint policy requires error severity in override\[\d+\] \(test\/\*\*\/\*\.test\.ts\): typescript\/no-explicit-any/,
    );

    const overrideCategoryDowngrade = cloneLint(originalLint);
    assert.ok(Array.isArray(overrideCategoryDowngrade.overrides));
    overrideCategoryDowngrade.overrides.push({
      files: ["src/**/*.ts"],
      categories: { correctness: "off" },
    });
    assertLintFails(
      run,
      lintPath,
      originalLint,
      overrideCategoryDowngrade,
      /Oxlint category downgraded in override\[\d+\] \(src\/\*\*\/\*\.ts\): correctness/,
    );

    const missingJsPlugin = cloneLint(originalLint);
    missingJsPlugin.jsPlugins = [];
    assertLintFails(
      run,
      lintPath,
      originalLint,
      missingJsPlugin,
      /Oxlint policy missing jsPlugin: \.\/scripts\/oxlint-suppressions-plugin\.mjs/,
    );

    const disabledSuppressionsRule = cloneLint(originalLint);
    assert.ok(isRecord(disabledSuppressionsRule.rules));
    disabledSuppressionsRule.rules["repo-policy/no-disables"] = "off";
    assertLintFails(
      run,
      lintPath,
      originalLint,
      disabledSuppressionsRule,
      /Oxlint policy downgrade in root rules: repo-policy\/no-disables/,
    );

    const overrideDisabledSuppressionsRule = cloneLint(originalLint);
    assert.ok(Array.isArray(overrideDisabledSuppressionsRule.overrides));
    overrideDisabledSuppressionsRule.overrides.push({
      files: ["src/**/*.ts"],
      rules: { "repo-policy/no-disables": "off" },
    });
    assertLintFails(
      run,
      lintPath,
      originalLint,
      overrideDisabledSuppressionsRule,
      /Oxlint policy requires error severity in override\[\d+\] \(src\/\*\*\/\*\.ts\): repo-policy\/no-disables/,
    );

    const disabledRequireImports = cloneLint(originalLint);
    assert.ok(isRecord(disabledRequireImports.rules));
    disabledRequireImports.rules["typescript/no-require-imports"] = "off";
    assertLintFails(
      run,
      lintPath,
      originalLint,
      disabledRequireImports,
      /Oxlint policy downgrade in root rules: typescript\/no-require-imports/,
    );

    const overrideDisabledRequireImports = cloneLint(originalLint);
    assert.ok(Array.isArray(overrideDisabledRequireImports.overrides));
    overrideDisabledRequireImports.overrides.push({
      files: ["test/**/*.test.ts"],
      rules: { "typescript/no-require-imports": "off" },
    });
    assertLintFails(
      run,
      lintPath,
      originalLint,
      overrideDisabledRequireImports,
      /Oxlint policy requires error severity in override\[\d+\] \(test\/\*\*\/\*\.test\.ts\): typescript\/no-require-imports/,
    );

    const missingBoundaryOverride = cloneLint(originalLint);
    assert.ok(Array.isArray(missingBoundaryOverride.overrides));
    missingBoundaryOverride.overrides = missingBoundaryOverride.overrides.filter(
      (entry) =>
        !(
          isRecord(entry) &&
          isRecord(entry.rules) &&
          "eslint/no-restricted-imports" in entry.rules
        ),
    );
    assertLintFails(
      run,
      lintPath,
      originalLint,
      missingBoundaryOverride,
      /Oxlint policy missing non-test eslint\/no-restricted-imports override excluding test\/\*\*/,
    );

    const weakenedBoundaryPattern = cloneLint(originalLint);
    assert.ok(Array.isArray(weakenedBoundaryPattern.overrides));
    const boundaryOverride = weakenedBoundaryPattern.overrides.find(
      (entry): entry is Record<string, unknown> =>
        isRecord(entry) && isRecord(entry.rules) && "eslint/no-restricted-imports" in entry.rules,
    );
    assert.ok(boundaryOverride !== undefined && isRecord(boundaryOverride.rules));
    boundaryOverride.rules["eslint/no-restricted-imports"] = [
      "error",
      { patterns: [{ regex: "^\\./only-root-test/" }] },
    ];
    assertLintFails(
      run,
      lintPath,
      originalLint,
      weakenedBoundaryPattern,
      /Oxlint policy weakened in override\[\d+\]/,
    );

    const droppedExcludeFiles = cloneLint(originalLint);
    assert.ok(Array.isArray(droppedExcludeFiles.overrides));
    const boundaryWithoutExclude = droppedExcludeFiles.overrides.find(
      (entry): entry is Record<string, unknown> =>
        isRecord(entry) && isRecord(entry.rules) && "eslint/no-restricted-imports" in entry.rules,
    );
    assert.ok(boundaryWithoutExclude !== undefined);
    delete boundaryWithoutExclude.excludeFiles;
    assertLintFails(
      run,
      lintPath,
      originalLint,
      droppedExcludeFiles,
      /Oxlint policy missing non-test eslint\/no-restricted-imports override excluding test\/\*\*/,
    );

    const overrideDisabledRestrictedImports = cloneLint(originalLint);
    assert.ok(Array.isArray(overrideDisabledRestrictedImports.overrides));
    overrideDisabledRestrictedImports.overrides.push({
      files: ["src/**/*.ts"],
      rules: { "eslint/no-restricted-imports": "off" },
    });
    assertLintFails(
      run,
      lintPath,
      originalLint,
      overrideDisabledRestrictedImports,
      /Oxlint policy weakened in override\[\d+\] \(src\/\*\*\/\*\.ts\): eslint\/no-restricted-imports/,
    );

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
