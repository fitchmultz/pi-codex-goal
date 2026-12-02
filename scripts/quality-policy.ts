import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "../src/validation.ts";
import { CHECKS } from "./check.ts";
import {
  ERROR_ONLY,
  hasOnlyKeys,
  isPlainObject,
  matchesObjectFloor,
  matchesRuleFloor,
  REQUIRED_APPENDIX_A_RULES,
  REVIEWED_COMPACTION_NO_PARAM_REASSIGN_FLOOR,
  REVIEWED_NODE_TEST_FLOATING_PROMISES_FLOOR,
  type RuleFloor,
} from "./quality-floors.ts";

const SOURCE = /\.[cm]?[jt]sx?$/;
const FORMAT = /\.(?:[cm]?[jt]sx?|jsonc?|mdx?|ya?ml|css|scss|less|html|vue|svelte|graphql|gql)$/;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const COMMANDS = {
  check: "node scripts/check.ts",
  lint: "oxlint --deny-warnings .",
  "lint:agent": "oxlint --deny-warnings --format=agent .",
  "lint:fix": "oxlint --fix .",
  format: "oxfmt --write .",
  "format:check": "oxfmt --check .",
  typecheck: "tsc",
  "policy:check": "node scripts/quality-policy.ts",
  test: "node --test test/*.test.ts",
  "test:quality": "node --test test/quality/*.test.ts",
  "pack:check": "npm pack --dry-run",
  "check:compat": "npm run check",
  prepublishOnly: "npm run check",
};

const REQUIRED_PLUGINS = ["eslint", "typescript", "unicorn", "oxc", "import", "promise"] as const;
const SUPPRESSIONS_PLUGIN = "./scripts/oxlint-suppressions-plugin.mjs";
const SUPPRESSIONS_RULE = "repo-policy/no-disables";
const REQUIRE_IMPORTS_RULE = "typescript/no-require-imports";
const RESTRICTED_IMPORTS_RULE = "eslint/no-restricted-imports";
const NON_TEST_SOURCE_GLOB = "**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}";
const TEST_IMPORT_PATTERN = "^(\\.{1,2}/)+test/";
const REQUIRED_CATEGORIES = ["correctness", "suspicious", "perf"] as const;
const STRUCTURAL_RULE_NAMES = new Set(["complexity", "max-depth", "max-params", "max-lines"]);
const FORBIDDEN_STRUCTURAL_RULES = new Set(["max-lines-per-function", "max-statements"]);
const ALLOWED_ROOT_OFF_RULES = new Set([
  "typescript/prefer-readonly-parameter-types",
  "no-await-in-loop",
  "require-await",
  "typescript/require-await",
  "typescript/consistent-return",
  "no-underscore-dangle",
  "unicorn/consistent-function-scoping",
  "unicorn/no-array-sort",
  "unicorn/no-array-reverse",
  "no-control-regex",
  "typescript/strict-void-return",
]);
const DECLARATION_GLOB = /^(?!.*!)(?!.*\.\.)[^{}]*\.d\.(?:[cm]?ts|\{(?:[cm]?ts)(?:,[cm]?ts)*\})$/;
const TYPE_TEST_GLOB =
  /^(?!.*!)(?!.*\.\.)[^{}]*\.test-d\.(?:[cm]?ts|\{(?:[cm]?ts)(?:,[cm]?ts)*\})$/;
const TEST_FILE_GLOB =
  /^(?!.*!)(?!.*\.\.)[^{}]*\.(?:test|spec)\.(?:[cm]?[jt]sx?|\{(?:[cm]?[jt]sx?)(?:,[cm]?[jt]sx?)*\})$/;
const TEST_DIR_GLOB =
  /^(?!.*!)(?!.*\.\.)(?:(?:\*\*\/)?__tests__\/|test\/support\/)[^{}]*(?:\{(?:[cm]?[jt]sx?)(?:,[cm]?[jt]sx?)*\})?$/;

type StructuralLimits = {
  readonly complexity: number;
  readonly depth: number;
  readonly params: number;
  readonly maxLines: number;
  readonly allowOff?: ReadonlySet<string>;
};

type OverrideProfile = {
  readonly scope: string;
  readonly isTestOverride: boolean;
  readonly structuralLimits: StructuralLimits;
  readonly allowNodeTestFloatingPromises: boolean;
  readonly allowTypeTestBanTsComment: boolean;
  readonly allowCompactionParamReassign: boolean;
};

const PRODUCTION_LIMITS: StructuralLimits = {
  complexity: 10,
  depth: 3,
  params: 5,
  maxLines: 800,
};
const TEST_LIMITS: StructuralLimits = {
  complexity: 15,
  depth: 4,
  params: 6,
  maxLines: 800,
  allowOff: new Set(["max-lines"]),
};
const DECLARATION_LIMITS: StructuralLimits = {
  complexity: 10,
  depth: 3,
  params: 5,
  maxLines: 800,
  allowOff: STRUCTURAL_RULE_NAMES,
};
const REQUIRED_COMPILER_OPTIONS: Record<string, boolean> = {
  strict: true,
  noImplicitReturns: true,
  noFallthroughCasesInSwitch: true,
  noImplicitOverride: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  noUncheckedSideEffectImports: true,
  forceConsistentCasingInFileNames: true,
  noCheck: false,
  allowJs: true,
  checkJs: true,
};

function command(root: string, executable: string, args: string[]): string {
  const result = spawnSync(executable, args, { cwd: root, encoding: "utf8" });
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.status, 0, `${executable} ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

function record(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  assert.ok(isPlainObject(value), "Expected a JSON object");
  return value;
}

function ruleSeverity(entry: unknown): string | undefined {
  if (typeof entry === "string") {
    return entry;
  }
  if (Array.isArray(entry) && typeof entry[0] === "string") {
    return entry[0];
  }
  return undefined;
}

function ruleOptions(entry: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(entry) && isPlainObject(entry[1])) {
    return entry[1];
  }
  return undefined;
}

function structuralLimitFor(ruleName: string, limits: StructuralLimits): number {
  switch (ruleName) {
    case "complexity":
      return limits.complexity;
    case "max-depth":
      return limits.depth;
    case "max-params":
      return limits.params;
    case "max-lines":
      return limits.maxLines;
    default:
      assert.fail(`Unexpected structural rule: ${ruleName}`);
  }
}

function structuralExtraValid(ruleName: string, options: Record<string, unknown>): boolean {
  switch (ruleName) {
    case "complexity":
      return (
        (options.variant === "modified" ||
          options.variant === "classic" ||
          options.variant === undefined) &&
        hasOnlyKeys(options, ["max", "variant"])
      );
    case "max-depth":
    case "max-params":
      return hasOnlyKeys(options, ["max"]);
    case "max-lines":
      return (
        (options.skipBlankLines === undefined || typeof options.skipBlankLines === "boolean") &&
        (options.skipComments === undefined || typeof options.skipComments === "boolean") &&
        hasOnlyKeys(options, ["max", "skipBlankLines", "skipComments"])
      );
    default:
      return false;
  }
}

function isValidStructuralMax(
  ruleName: string,
  options: Record<string, unknown> | undefined,
  limits: StructuralLimits,
): options is Record<string, unknown> {
  const limit = structuralLimitFor(ruleName, limits);
  const minimum = ruleName === "max-params" ? 0 : 1;
  return (
    options !== undefined &&
    typeof options.max === "number" &&
    Number.isFinite(options.max) &&
    options.max >= minimum &&
    options.max <= limit
  );
}

function checkStructuralEntry(
  ruleName: string,
  entry: unknown,
  limits: StructuralLimits,
  scope: string,
): void {
  if (ruleSeverity(entry) === "off" && limits.allowOff?.has(ruleName) === true) {
    return;
  }
  const options = ruleOptions(entry);
  assert.ok(
    ruleSeverity(entry) === "error" &&
      isValidStructuralMax(ruleName, options, limits) &&
      structuralExtraValid(ruleName, options),
    `Oxlint policy floor violated in ${scope}: ${ruleName}`,
  );
}

function checkRequiredRule(name: string, entry: unknown, floor: RuleFloor, scope: string): void {
  assert.equal(
    ruleSeverity(entry),
    "error",
    `Oxlint policy requires error severity in ${scope}: ${name}`,
  );
  assert.ok(
    matchesRuleFloor(entry, floor),
    `Oxlint policy required options mismatch in ${scope}: ${name}`,
  );
}

function checkRootRules(rules: Record<string, unknown>): void {
  for (const [name, entry] of Object.entries(rules)) {
    assert.ok(!FORBIDDEN_STRUCTURAL_RULES.has(name), `root: remove ${name}`);
    const severity = ruleSeverity(entry);
    assert.notEqual(severity, "warn", `Oxlint policy disallows warn severity: ${name}`);
    assert.ok(
      severity === "error" || severity === "off",
      `Oxlint policy invalid severity in root rules: ${name}`,
    );
    if (severity === "off") {
      assert.ok(ALLOWED_ROOT_OFF_RULES.has(name), `Oxlint policy downgrade in root rules: ${name}`);
    }
  }
  for (const [name, floor] of Object.entries(REQUIRED_APPENDIX_A_RULES)) {
    checkRequiredRule(name, rules[name], floor, "root");
  }
  checkRequiredRule(SUPPRESSIONS_RULE, rules[SUPPRESSIONS_RULE], ERROR_ONLY, "root");
  checkRequiredRule(REQUIRE_IMPORTS_RULE, rules[REQUIRE_IMPORTS_RULE], ERROR_ONLY, "root");
  for (const name of STRUCTURAL_RULE_NAMES) {
    checkStructuralEntry(name, rules[name], PRODUCTION_LIMITS, "root");
  }
}

function matchesRestrictedTestImports(entry: unknown): boolean {
  if (ruleSeverity(entry) !== "error") {
    return false;
  }
  const options = ruleOptions(entry);
  return (
    options !== undefined &&
    hasOnlyKeys(options, ["patterns", "paths"]) &&
    Array.isArray(options.patterns) &&
    options.patterns.some(
      (pattern) =>
        isPlainObject(pattern) &&
        pattern.regex === TEST_IMPORT_PATTERN &&
        hasOnlyKeys(pattern, ["regex", "message"]),
    )
  );
}

function checkCategories(categories: Record<string, unknown>, scope: string): void {
  for (const [category, severity] of Object.entries(categories)) {
    assert.notEqual(severity, "warn", `Oxlint ${scope} disallows warn category: ${category}`);
    assert.ok(
      severity === "error" || severity === "off",
      `Invalid Oxlint category severity in ${scope}: ${category}`,
    );
    if ((REQUIRED_CATEGORIES as readonly string[]).includes(category)) {
      assert.equal(severity, "error", `Oxlint category downgraded in ${scope}: ${category}`);
    }
  }
}

function checkTypeTestBanTsComment(entry: unknown, scope: string): void {
  assert.equal(
    ruleSeverity(entry),
    "error",
    `Oxlint policy requires error severity in ${scope}: typescript/ban-ts-comment`,
  );
  const options = ruleOptions(entry);
  assert.ok(options !== undefined, `Oxlint ${scope} missing typescript/ban-ts-comment options`);
  const expectError = options["ts-expect-error"];
  const validExpectError =
    expectError === true ||
    (expectError === "allow-with-description" &&
      typeof options.minimumDescriptionLength === "number" &&
      Number.isFinite(options.minimumDescriptionLength) &&
      options.minimumDescriptionLength >= 10);
  const allowedKeys =
    expectError === "allow-with-description"
      ? ["ts-check", "ts-expect-error", "ts-ignore", "ts-nocheck", "minimumDescriptionLength"]
      : ["ts-check", "ts-expect-error", "ts-ignore", "ts-nocheck"];
  assert.ok(
    options["ts-check"] === false &&
      validExpectError &&
      options["ts-ignore"] === true &&
      options["ts-nocheck"] === true &&
      hasOnlyKeys(options, allowedKeys),
    `Oxlint policy weakened in ${scope}: typescript/ban-ts-comment`,
  );
}

function overrideProfile(files: readonly string[], index: number): OverrideProfile {
  const scope = `override[${index}] (${files.join(", ")})`;
  if (files.every((file) => DECLARATION_GLOB.test(file))) {
    return {
      scope,
      isTestOverride: false,
      structuralLimits: DECLARATION_LIMITS,
      allowNodeTestFloatingPromises: false,
      allowTypeTestBanTsComment: false,
      allowCompactionParamReassign: false,
    };
  }
  if (files.every((file) => TYPE_TEST_GLOB.test(file))) {
    return {
      scope,
      isTestOverride: true,
      structuralLimits: TEST_LIMITS,
      allowNodeTestFloatingPromises: false,
      allowTypeTestBanTsComment: true,
      allowCompactionParamReassign: false,
    };
  }
  if (files.every((file) => TEST_FILE_GLOB.test(file) || TEST_DIR_GLOB.test(file))) {
    return {
      scope,
      isTestOverride: true,
      structuralLimits: TEST_LIMITS,
      allowNodeTestFloatingPromises: files.every((file) => TEST_FILE_GLOB.test(file)),
      allowTypeTestBanTsComment: false,
      allowCompactionParamReassign: false,
    };
  }
  return {
    scope,
    isTestOverride: false,
    structuralLimits: PRODUCTION_LIMITS,
    allowNodeTestFloatingPromises: false,
    allowTypeTestBanTsComment: false,
    allowCompactionParamReassign: files.length === 1 && files[0] === "src/goal-compaction.ts",
  };
}

function checkReviewedOverrideRule(
  name: string,
  entry: unknown,
  profile: OverrideProfile,
): boolean {
  if (name === "typescript/no-floating-promises" && profile.allowNodeTestFloatingPromises) {
    assert.ok(
      ruleSeverity(entry) === "error" &&
        matchesObjectFloor(entry, REVIEWED_NODE_TEST_FLOATING_PROMISES_FLOOR),
      `Oxlint policy weakened in ${profile.scope}: ${name}`,
    );
    return true;
  }
  if (name === "typescript/ban-ts-comment" && profile.allowTypeTestBanTsComment) {
    checkTypeTestBanTsComment(entry, profile.scope);
    return true;
  }
  if (name === "no-param-reassign" && profile.allowCompactionParamReassign) {
    assert.ok(
      ruleSeverity(entry) === "error" &&
        matchesObjectFloor(entry, REVIEWED_COMPACTION_NO_PARAM_REASSIGN_FLOOR),
      `Oxlint policy weakened in ${profile.scope}: ${name}`,
    );
    return true;
  }
  return false;
}

function checkBoundaryOverrideRule(
  name: string,
  entry: unknown,
  profile: OverrideProfile,
): boolean {
  if (name === REQUIRE_IMPORTS_RULE) {
    checkRequiredRule(name, entry, ERROR_ONLY, profile.scope);
    return true;
  }
  if (
    (name === RESTRICTED_IMPORTS_RULE || name === "no-restricted-imports") &&
    !profile.isTestOverride
  ) {
    assert.ok(
      matchesRestrictedTestImports(entry),
      `Oxlint policy weakened in ${profile.scope}: ${name}`,
    );
    return true;
  }
  return false;
}

function checkOverrideRule(name: string, entry: unknown, profile: OverrideProfile): void {
  assert.ok(!FORBIDDEN_STRUCTURAL_RULES.has(name), `${profile.scope}: remove ${name}`);
  const severity = ruleSeverity(entry);
  assert.notEqual(severity, "warn", `Oxlint override disallows warn severity: ${name}`);
  assert.ok(
    severity === "error" || severity === "off",
    `Oxlint override invalid severity in ${profile.scope}: ${name}`,
  );
  if (STRUCTURAL_RULE_NAMES.has(name)) {
    checkStructuralEntry(name, entry, profile.structuralLimits, profile.scope);
    return;
  }
  if (checkReviewedOverrideRule(name, entry, profile)) {
    return;
  }
  if (checkBoundaryOverrideRule(name, entry, profile)) {
    return;
  }
  if (name === SUPPRESSIONS_RULE) {
    checkRequiredRule(name, entry, ERROR_ONLY, profile.scope);
    return;
  }
  const floor = REQUIRED_APPENDIX_A_RULES[name];
  if (floor !== undefined) {
    checkRequiredRule(name, entry, floor, profile.scope);
    return;
  }
  if (severity === "off") {
    assert.ok(
      ALLOWED_ROOT_OFF_RULES.has(name),
      `Oxlint policy downgrade in ${profile.scope}: ${name}`,
    );
  }
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((file): file is string => typeof file === "string" && file.length > 0)
  );
}

function checkOverride(
  override: Record<string, unknown>,
  index: number,
  rootPlugins: Set<string>,
): void {
  if (Array.isArray(override.plugins)) {
    for (const plugin of override.plugins) {
      assert.ok(
        typeof plugin === "string" && !rootPlugins.has(plugin),
        `Oxlint override must not repeat root plugin: ${String(plugin)}`,
      );
    }
  }
  assert.ok(
    isNonEmptyStringArray(override.files),
    `Oxlint override[${index}] must specify non-empty string files`,
  );
  if (override.excludeFiles !== undefined) {
    assert.ok(
      isNonEmptyStringArray(override.excludeFiles),
      `Oxlint override[${index}] excludeFiles must specify non-empty string files`,
    );
  }
  const profile = overrideProfile(override.files, index);
  assert.equal(
    override.jsPlugins,
    undefined,
    `Oxlint ${profile.scope} must not reconfigure jsPlugins`,
  );
  if (override.categories !== undefined) {
    assert.ok(
      isPlainObject(override.categories),
      `Oxlint ${profile.scope} categories must be an object`,
    );
    checkCategories(override.categories, profile.scope);
  }
  if (override.rules !== undefined) {
    assert.ok(isPlainObject(override.rules), `Oxlint ${profile.scope} rules must be an object`);
    for (const [name, entry] of Object.entries(override.rules)) {
      checkOverrideRule(name, entry, profile);
    }
  }
}

function checkImportBoundaryOverride(overrides: unknown): void {
  const hasNonTestBoundary =
    Array.isArray(overrides) &&
    overrides.some(
      (entry) =>
        isPlainObject(entry) &&
        Array.isArray(entry.files) &&
        entry.files.includes(NON_TEST_SOURCE_GLOB) &&
        Array.isArray(entry.excludeFiles) &&
        entry.excludeFiles.length === 1 &&
        entry.excludeFiles[0] === "test/**" &&
        isPlainObject(entry.rules) &&
        matchesRestrictedTestImports(entry.rules[RESTRICTED_IMPORTS_RULE]),
    );
  assert.ok(
    hasNonTestBoundary,
    `Oxlint policy missing non-test ${RESTRICTED_IMPORTS_RULE} override excluding test/**`,
  );
}

function checkLintConfig(root: string): void {
  const lint = record(readFileSync(join(root, ".oxlintrc.json"), "utf8"));
  assert.ok(Array.isArray(lint.plugins), "Oxlint plugins must be an array");
  const rootPlugins = new Set(lint.plugins.filter((p): p is string => typeof p === "string"));
  for (const plugin of REQUIRED_PLUGINS) {
    assert.ok(rootPlugins.has(plugin), `Oxlint policy missing base plugin: ${plugin}`);
  }
  assert.ok(
    Array.isArray(lint.jsPlugins) && lint.jsPlugins.includes(SUPPRESSIONS_PLUGIN),
    `Oxlint policy missing jsPlugin: ${SUPPRESSIONS_PLUGIN}`,
  );
  assert.ok(isPlainObject(lint.categories), "Oxlint categories must be an object");
  for (const category of REQUIRED_CATEGORIES) {
    assert.equal(lint.categories[category], "error", `Oxlint category downgraded: ${category}`);
  }
  checkCategories(lint.categories, "root");
  assert.ok(isPlainObject(lint.options), "Oxlint options must be an object");
  assert.equal(lint.options.typeAware, true, "Oxlint must enable typeAware");
  assert.equal(lint.options.denyWarnings, true, "Oxlint must enable denyWarnings");
  assert.equal(
    lint.options.reportUnusedDisableDirectives,
    "error",
    "Oxlint must error on unused disable directives",
  );
  assert.equal(
    lint.options.respectEslintDisableDirectives,
    false,
    "Oxlint must disable eslint disable directives",
  );
  assert.ok(isPlainObject(lint.rules), "Oxlint rules must be an object");
  checkRootRules(lint.rules);
  if (lint.overrides !== undefined) {
    assert.ok(Array.isArray(lint.overrides), "Oxlint overrides must be an array");
    for (const [index, entry] of lint.overrides.entries()) {
      assert.ok(isPlainObject(entry), `Oxlint override[${index}] must be an object`);
      checkOverride(entry, index, rootPlugins);
    }
  }
  checkImportBoundaryOverride(lint.overrides);
}

function checkConfiguration(root: string, inventory: string[]): void {
  checkLintConfig(root);
  record(readFileSync(join(root, ".oxfmtrc.json"), "utf8"));
  assert.ok(!existsSync(join(root, ".oxfmtignore")), "Migrate .oxfmtignore to ignorePatterns");
  const manifest = record(readFileSync(join(root, "package.json"), "utf8"));
  assert.ok(isRecord(manifest.scripts));
  for (const [name, expected] of Object.entries(COMMANDS)) {
    assert.equal(manifest.scripts[name], expected, `Required command changed: ${name}`);
  }
  assert.deepEqual(CHECKS, [
    "format:check",
    "lint",
    "typecheck",
    "policy:check",
    "test",
    "test:quality",
    "pack:check",
  ]);
  for (const file of inventory) {
    if (
      /^(?:\.ox(?:lint|fmt)rc\.|ox(?:lint|fmt)\.config\.|tsconfig.*\.|\.eslint|eslint\.config|\.prettier|prettier\.config)/.test(
        basename(file),
      )
    ) {
      assert.ok(
        [".oxlintrc.json", ".oxfmtrc.json", "tsconfig.json"].includes(file),
        `Unmapped quality configuration: ${file}`,
      );
    }
  }
}

function checkCompiler(root: string, sources: string[]): void {
  const tsc = join(root, "node_modules/typescript/bin/tsc");
  const config = record(command(root, process.execPath, [tsc, "--showConfig"]));
  assert.ok(isRecord(config.compilerOptions));
  for (const [name, value] of Object.entries(REQUIRED_COMPILER_OPTIONS)) {
    assert.equal(config.compilerOptions[name], value, `Compiler requirement: ${name}`);
  }
  for (const name of [
    "noImplicitAny",
    "noImplicitThis",
    "strictNullChecks",
    "strictFunctionTypes",
    "strictBindCallApply",
    "strictBuiltinIteratorReturn",
    "strictPropertyInitialization",
    "alwaysStrict",
    "useUnknownInCatchVariables",
  ]) {
    assert.notEqual(
      config.compilerOptions[name],
      false,
      `Compiler strict-family relaxation: ${name}`,
    );
  }
  const files = new Set(
    command(root, process.execPath, [tsc, "--listFilesOnly"])
      .trim()
      .split(/\r?\n/)
      .map((path) => realpathSync(path)),
  );
  for (const source of sources) {
    assert.ok(files.has(realpathSync(join(root, source))), `Unowned compiler source: ${source}`);
    assert.ok(
      !/\.d\.[cm]?ts$/.test(source),
      `${source}: add an independently checked skipLibCheck:false declaration project before owning declarations`,
    );
  }
}

function checkCoverage(root: string, inventory: string[]): string[] {
  const sources = inventory.filter((file) => SOURCE.test(file));
  assert.ok(sources.length > 0, "Empty source inventory");
  const lint = join(root, "node_modules/oxlint/bin/oxlint");
  const selected = new Set(
    command(root, process.execPath, [lint, "--debug=files", "."])
      .trim()
      .split(/\r?\n/)
      .map((file) => realpathSync(resolve(root, file))),
  );
  for (const file of sources) {
    assert.ok(selected.has(realpathSync(join(root, file))), `Unowned lint source: ${file}`);
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)) {
      assert.ok(
        /^test\/(?:quality\/)?[^/]+\.test\.ts$/.test(file),
        `Unmapped test command/profile: ${file}`,
      );
    } else if (file.startsWith("test/")) {
      assert.ok(
        file.startsWith("test/support/") || /\.test-d\.[cm]?ts$/.test(file),
        `Unmapped test support: ${file}`,
      );
    }
  }
  const ignored = spawnSync("git", ["check-ignore", "--no-index", "--stdin"], {
    cwd: root,
    input: inventory.filter((file) => FORMAT.test(file)).join("\n") + "\n",
    encoding: "utf8",
  });
  if (ignored.error) {
    throw ignored.error;
  }
  assert.ok(ignored.status === 0 || ignored.status === 1, ignored.stderr);
  assert.equal(
    ignored.stdout.trim(),
    "",
    "Maintained files excluded from the formatter by Git ignores",
  );
  return sources;
}

export function checkPolicy(root: string): void {
  const inventory = [
    ...new Set(
      command(root, "git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).split(
        "\0",
      ),
    ),
  ].filter((file) => file.length > 0 && existsSync(join(root, file)));
  checkConfiguration(root, inventory);
  const sources = checkCoverage(root, inventory);
  checkCompiler(root, sources);
  console.log(
    `Policy and coverage: ${sources.length} maintained JS/TS files, one checked compiler project.`,
  );
}

const entry = process.argv[1];
if (
  entry !== undefined &&
  existsSync(entry) &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry)
) {
  checkPolicy(ROOT);
}
