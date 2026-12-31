import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isRecord } from "../src/validation.ts";
import { PYTHON_CHECKS, RUNTIME_CHECKS, STATIC_CHECKS, WORKFLOW_CHECKS } from "./check.ts";

const SOURCE = /\.[cm]?[jt]sx?$/;
const PYTHON_SOURCE = /\.pyi?$/;
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const FORMAT =
  /\.(?:[cm]?[jt]sx?|jsonc?|mdx?|ya?ml|toml|css|scss|less|html|vue|svelte|graphql|gql)$/;
const ROOT = resolve(import.meta.dirname, "..");
const OXLINT = join(ROOT, "node_modules/oxlint/bin/oxlint");
const COMMANDS = {
  check: "node scripts/check.ts",
  "check:static": "node scripts/check.ts static",
  "check:size": "sh tools/check-size.sh",
  "check:waivers": "node tools/check-waivers.mjs --probe",
  "check:runtime": "node scripts/check.ts runtime",
  "check:python": "node scripts/check.ts python",
  "check:workflows": "node scripts/check.ts workflows",
  lint: "oxlint --deny-warnings .",
  "lint:agent": "oxlint --deny-warnings --format=agent .",
  "lint:fix": "oxlint --fix .",
  "lint:python": "ruff check .",
  "lint:workflows": "node scripts/lint-workflows.ts",
  format: "oxfmt --write .",
  "format:check": "oxfmt --check .",
  "format:python": "ruff format .",
  "format:python:check": "ruff format --check .",
  typecheck: "tsc",
  "typecheck:python": "node scripts/python-policy.ts typecheck",
  "policy:check": "node scripts/quality-policy.ts",
  "policy:python": "node scripts/python-policy.ts",
  test: "node --test --test-randomize test/*.test.ts",
  "test:python": "python3 -W error -m unittest discover -s test -p 'test_*.py'",
  "test:quality": "node --test --test-randomize test/quality/*.test.ts",
  "pack:check": "npm pack --dry-run --ignore-scripts",
  "check:compat": "npm run check",
  prepublishOnly: "npm run check",
};

const REQUIRED_COMPILER_OPTIONS: Record<string, boolean> = {
  strict: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  noImplicitReturns: true,
  noFallthroughCasesInSwitch: true,
  noImplicitOverride: true,
  noUncheckedIndexedAccess: true,
  noPropertyAccessFromIndexSignature: true,
  exactOptionalPropertyTypes: true,
  noUncheckedSideEffectImports: true,
  allowUnusedLabels: false,
  allowUnreachableCode: false,
  verbatimModuleSyntax: true,
  erasableSyntaxOnly: true,
  isolatedDeclarations: false,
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

function record(text: string, source: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`${source}: invalid JSON: ${error.message}`, { cause: error });
    }
    throw error;
  }
  assert.ok(isRecord(value), `${source}: expected a JSON object`);
  return value;
}

function checkConfiguration(root: string, inventory: string[]): void {
  for (const file of [
    ".fitchhub/standards-record.json",
    "tools/check-size.sh",
    "tools/check-waivers.mjs",
  ]) {
    assert.ok(inventory.includes(file), `Missing maintained quality gate file: ${file}`);
  }
  const lint = record(command(root, process.execPath, [OXLINT, "--print-config"]), "Oxlint config");
  const lintOptions = lint["options"];
  assert.ok(isRecord(lintOptions));
  assert.equal(lintOptions["typeAware"], true, "Oxlint must enable typeAware");
  assert.equal(lintOptions["denyWarnings"], true, "Oxlint must deny warnings");
  assert.equal(lintOptions["reportUnusedDisableDirectives"], "deny");
  assert.equal(lintOptions["respectEslintDisableDirectives"], false);
  assert.ok(!existsSync(join(root, "oxlint-suppressions.json")), "Remove bulk lint suppressions");
  record(readFileSync(join(root, ".oxfmtrc.json"), "utf8"), ".oxfmtrc.json");
  assert.ok(!existsSync(join(root, ".oxfmtignore")), "Migrate .oxfmtignore to ignorePatterns");
  const manifest = record(readFileSync(join(root, "package.json"), "utf8"), "package.json");
  const scripts = manifest["scripts"];
  assert.ok(isRecord(scripts));
  for (const [name, expected] of Object.entries(COMMANDS)) {
    assert.equal(scripts[name], expected, `Required command changed: ${name}`);
  }
  assert.deepEqual(STATIC_CHECKS, [
    "format:check",
    "lint",
    "policy:check",
    "check:size",
    "check:waivers",
    "test:quality",
    "pack:check",
  ]);
  assert.deepEqual(RUNTIME_CHECKS, ["typecheck", "test"]);
  assert.deepEqual(PYTHON_CHECKS, [
    "policy:python",
    "lint:python",
    "format:python:check",
    "typecheck:python",
    "test:python",
  ]);
  assert.deepEqual(WORKFLOW_CHECKS, ["lint:workflows"]);
  for (const file of inventory) {
    if (
      /^(?:\.ox(?:lint|fmt)rc\.|ox(?:lint|fmt)\.config\.|tsconfig.*\.|\.eslint|eslint\.config|\.prettier|prettier\.config|\.?ruff\.toml|ty\.toml|\.python-version|pyproject\.toml|pyrightconfig\.json|mypy\.ini|\.flake8)/.test(
        basename(file),
      )
    ) {
      assert.ok(
        [
          ".oxlintrc.json",
          ".oxfmtrc.json",
          "tsconfig.json",
          "ruff.toml",
          "ty.toml",
          ".python-version",
        ].includes(file),
        `Unmapped quality configuration: ${file}`,
      );
    }
  }
}

function checkPythonAndWorkflows(
  root: string,
  inventory: string[],
): { pythonSources: string[]; workflows: string[] } {
  for (const config of [".python-version", "ruff.toml", "ty.toml"]) {
    assert.ok(existsSync(join(root, config)), `Missing Python quality configuration: ${config}`);
  }
  const pythonVersion = readFileSync(join(root, ".python-version"), "utf8").trim();
  assert.match(
    pythonVersion,
    /^\d+\.\d+\.\d+$/,
    "Pin exact quality interpreter in .python-version",
  );
  const pythonSources = inventory.filter((file) => PYTHON_SOURCE.test(file));
  assert.ok(pythonSources.length > 0, "Empty Python source inventory");
  const workflows = inventory.filter((file) => WORKFLOW.test(file));
  assert.ok(workflows.length > 0, "Empty GitHub Actions workflow inventory");
  return { pythonSources, workflows };
}

function checkCompiler(root: string, sources: string[]): void {
  const tsc = join(root, "node_modules/typescript/bin/tsc");
  const config = record(
    command(root, process.execPath, [tsc, "--showConfig"]),
    "TypeScript config",
  );
  const compilerOptions = config["compilerOptions"];
  assert.ok(isRecord(compilerOptions));
  for (const [name, value] of Object.entries(REQUIRED_COMPILER_OPTIONS)) {
    assert.equal(compilerOptions[name], value, `Compiler requirement: ${name}`);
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
    assert.notEqual(compilerOptions[name], false, `Compiler strict-family relaxation: ${name}`);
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
  const selected = new Set(
    command(root, process.execPath, [OXLINT, "--debug=files", "."])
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
        file.startsWith("test/support/") || /\.(?:test|spec)-d\.[cm]?tsx?$/.test(file),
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

function checkPolicy(root: string): void {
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
  const { pythonSources, workflows } = checkPythonAndWorkflows(root, inventory);
  console.log(
    `Policy and coverage: ${sources.length} maintained JS/TS files, ${pythonSources.length} maintained Python files, ${workflows.length} GitHub Actions workflows, one checked compiler project.`,
  );
}

if (import.meta.main) {
  if (process.argv.length > 2) {
    throw new Error(`Unexpected arguments: ${process.argv.slice(2).join(" ")}`);
  }
  checkPolicy(ROOT);
}
