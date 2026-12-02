import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "../src/validation.ts";
import { CHECKS } from "./check.ts";
import { checkSource } from "./quality-source.ts";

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
const REQUIRED_CATEGORIES = ["correctness", "suspicious", "perf"] as const;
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
const REQUIRED_ROOT_RULES = [
  "array-callback-return",
  "typescript/no-explicit-any",
  "typescript/no-non-null-assertion",
  "typescript/no-unsafe-type-assertion",
  "typescript/no-floating-promises",
  "typescript/no-misused-promises",
  "no-param-reassign",
  "import/no-cycle",
  "unicorn/no-useless-undefined",
  "unicorn/no-abusive-eslint-disable",
] as const;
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
  assert.ok(isRecord(value), "Expected a JSON object");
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
  if (Array.isArray(entry) && isRecord(entry[1])) {
    return entry[1];
  }
  return undefined;
}

function checkNumericRuleFloor(
  rules: Record<string, unknown>,
  ruleName: string,
  maxAllowed: number,
  scope: string,
): void {
  const options = ruleOptions(rules[ruleName]);
  assert.ok(
    ruleSeverity(rules[ruleName]) === "error" &&
      typeof options?.max === "number" &&
      options.max <= maxAllowed,
    `Oxlint policy floor violated in ${scope}: ${ruleName}`,
  );
}

function checkLintStructuralFloor(
  rules: Record<string, unknown>,
  limits: { complexity: number; depth: number; params: number; maxLines: number },
  scope: string,
): void {
  checkNumericRuleFloor(rules, "complexity", limits.complexity, scope);
  checkNumericRuleFloor(rules, "max-depth", limits.depth, scope);
  checkNumericRuleFloor(rules, "max-params", limits.params, scope);
  checkNumericRuleFloor(rules, "max-lines", limits.maxLines, scope);
  assert.equal(
    rules["max-lines-per-function"],
    undefined,
    `${scope}: remove max-lines-per-function`,
  );
  assert.equal(rules["max-statements"], undefined, `${scope}: remove max-statements`);
}

function checkRootRules(rules: Record<string, unknown>): void {
  for (const [name, entry] of Object.entries(rules)) {
    const severity = ruleSeverity(entry);
    assert.notEqual(severity, "warn", `Oxlint policy disallows warn severity: ${name}`);
    if (severity === "off") {
      assert.ok(ALLOWED_ROOT_OFF_RULES.has(name), `Oxlint policy downgrade in root rules: ${name}`);
    }
  }
  for (const name of REQUIRED_ROOT_RULES) {
    assert.equal(
      ruleSeverity(rules[name]),
      "error",
      `Oxlint policy missing required rule: ${name}`,
    );
  }
  checkLintStructuralFloor(rules, { complexity: 10, depth: 3, params: 4, maxLines: 800 }, "root");
}

function checkOverrideRules(files: unknown[], rules: Record<string, unknown>): void {
  for (const [name, entry] of Object.entries(rules)) {
    assert.notEqual(
      ruleSeverity(entry),
      "warn",
      `Oxlint override disallows warn severity: ${name}`,
    );
  }
  if (files.includes("test/**/*.test.ts")) {
    const floating = ruleOptions(rules["typescript/no-floating-promises"]);
    assert.ok(floating !== undefined, "test override missing no-floating-promises options");
    assert.deepEqual(floating.allowForKnownSafeCalls, [
      { from: "package", package: "node:test", name: ["nodeTest"] },
    ]);
  }
  if (files.includes("src/goal-compaction.ts")) {
    const reassign = ruleOptions(rules["no-param-reassign"]);
    assert.ok(reassign !== undefined, "compaction override missing no-param-reassign options");
    assert.equal(reassign.props, true);
    assert.deepEqual(reassign.ignorePropertyModificationsFor, ["preparation"]);
  }
}

function checkOverride(override: Record<string, unknown>, rootPlugins: Set<string>): void {
  if (Array.isArray(override.plugins)) {
    for (const plugin of override.plugins) {
      assert.ok(
        typeof plugin === "string" && !rootPlugins.has(plugin),
        `Oxlint override must not repeat root plugin: ${String(plugin)}`,
      );
    }
  }
  if (!Array.isArray(override.files) || !isRecord(override.rules)) {
    return;
  }
  checkOverrideRules(override.files, override.rules);
}

function checkLintConfig(root: string): void {
  const lint = record(readFileSync(join(root, ".oxlintrc.json"), "utf8"));
  assert.ok(Array.isArray(lint.plugins), "Oxlint plugins must be an array");
  const rootPlugins = new Set(lint.plugins.filter((p): p is string => typeof p === "string"));
  for (const plugin of REQUIRED_PLUGINS) {
    assert.ok(rootPlugins.has(plugin), `Oxlint policy missing base plugin: ${plugin}`);
  }
  assert.ok(isRecord(lint.categories), "Oxlint categories must be an object");
  for (const category of REQUIRED_CATEGORIES) {
    assert.equal(lint.categories[category], "error", `Oxlint category downgraded: ${category}`);
  }
  assert.ok(isRecord(lint.options), "Oxlint options must be an object");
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
  assert.ok(isRecord(lint.rules), "Oxlint rules must be an object");
  checkRootRules(lint.rules);
  if (Array.isArray(lint.overrides)) {
    for (const entry of lint.overrides) {
      assert.ok(isRecord(entry), "Oxlint override must be an object");
      checkOverride(entry, rootPlugins);
    }
  }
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
  for (const file of sources) {
    checkSource(file, readFileSync(join(root, file), "utf8"));
  }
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
