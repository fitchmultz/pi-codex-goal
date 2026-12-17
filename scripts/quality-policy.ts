import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isRecord } from "../src/validation.ts";
import { RUNTIME_CHECKS, STATIC_CHECKS } from "./check.ts";

const SOURCE = /\.[cm]?[jt]sx?$/;
const FORMAT = /\.(?:[cm]?[jt]sx?|jsonc?|mdx?|ya?ml|css|scss|less|html|vue|svelte|graphql|gql)$/;
const ROOT = resolve(import.meta.dirname, "..");
const OXLINT = join(ROOT, "node_modules/oxlint/bin/oxlint");
const COMMANDS = {
  check: "node scripts/check.ts",
  "check:static": "node scripts/check.ts static",
  "check:runtime": "node scripts/check.ts runtime",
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

const REQUIRED_COMPILER_OPTIONS: Record<string, boolean> = {
  strict: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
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
  assert.ok(isRecord(value) && !Array.isArray(value), "Expected a JSON object");
  return value;
}

function checkConfiguration(root: string, inventory: string[]): void {
  const lint = record(command(root, process.execPath, [OXLINT, "--print-config"]));
  assert.ok(isRecord(lint.options));
  assert.equal(lint.options.typeAware, true, "Oxlint must enable typeAware");
  assert.equal(lint.options.denyWarnings, true, "Oxlint must deny warnings");
  assert.equal(lint.options.reportUnusedDisableDirectives, "deny");
  assert.equal(lint.options.respectEslintDisableDirectives, false);
  assert.ok(!existsSync(join(root, "oxlint-suppressions.json")), "Remove bulk lint suppressions");
  record(readFileSync(join(root, ".oxfmtrc.json"), "utf8"));
  assert.ok(!existsSync(join(root, ".oxfmtignore")), "Migrate .oxfmtignore to ignorePatterns");
  const manifest = record(readFileSync(join(root, "package.json"), "utf8"));
  assert.ok(isRecord(manifest.scripts));
  for (const [name, expected] of Object.entries(COMMANDS)) {
    assert.equal(manifest.scripts[name], expected, `Required command changed: ${name}`);
  }
  assert.deepEqual(STATIC_CHECKS, [
    "format:check",
    "lint",
    "policy:check",
    "test:quality",
    "pack:check",
  ]);
  assert.deepEqual(RUNTIME_CHECKS, ["typecheck", "test"]);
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
        file.startsWith("test/support/") || /\.(?:test|spec)-d\.[cm]?ts$/.test(file),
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
  console.log(
    `Policy and coverage: ${sources.length} maintained JS/TS files, one checked compiler project.`,
  );
}

if (import.meta.main) {
  checkPolicy(ROOT);
}
