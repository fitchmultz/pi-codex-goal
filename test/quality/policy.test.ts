import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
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

nodeTest(
  "the policy CLI gate verifies source discovery and rejects omitted compiler inputs or strictness relaxations",
  () => {
    using fixture = mkdtempDisposableSync(join(tmpdir(), "goal-policy-"));
    const directory = join(fixture.path, "linked");
    const source = join(fixture.path, "source");
    mkdirSync(source);
    symlinkSync(source, directory, "junction");
    for (const file of [
      ".gitattributes",
      ".gitignore",
      ".fitchhub/standards-record.json",
      ".oxlintrc.json",
      ".oxfmtrc.json",
      ".python-version",
      "package.json",
      "ruff.toml",
      "tsconfig.json",
      "ty.toml",
      "scripts/check.ts",
      "scripts/oxlint-suppressions-plugin.mjs",
      "scripts/quality-policy.ts",
      "src/validation.ts",
      "tools/check-size.sh",
      "tools/check-waivers.mjs",
    ]) {
      const target = join(directory, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(root, file), target);
    }
    mkdirSync(join(directory, ".github/workflows"), { recursive: true });
    writeFileSync(join(directory, ".github/workflows/test.yml"), "jobs: {}\n");
    writeFileSync(join(directory, "probe.py"), "");
    symlinkSync(join(root, "node_modules"), join(directory, "node_modules"), "junction");
    const initialized = spawnSync("git", ["init", "--quiet", "--template="], {
      cwd: directory,
      encoding: "utf8",
    });
    assert.ifError(initialized.error);
    assert.equal(initialized.status, 0, initialized.stderr);
    const run = (error?: RegExp) => {
      const result = spawnSync(process.execPath, [join(directory, "scripts/quality-policy.ts")], {
        cwd: directory,
        env: { ...process.env, PWD: directory },
        encoding: "utf8",
      });
      assert.ifError(result.error);
      assert.equal(result.status, error === undefined ? 0 : 1, result.stdout + result.stderr);
      if (error !== undefined) {
        assert.match(result.stderr, error);
      }
    };

    writeFileSync(join(directory, "coverage-probe.ts"), "export const covered = true;\n");
    mkdirSync(join(directory, "test"));
    writeFileSync(join(directory, "test/coverage.spec-d.ts"), "export type Input = string;\n");
    run();

    const baseline = join(directory, "oxlint-suppressions.json");
    writeFileSync(baseline, "{}");
    run(/Remove bulk lint suppressions/);
    rmSync(baseline);

    const compilerPath = join(directory, "tsconfig.json");
    const compiler: unknown = JSON.parse(readFileSync(compilerPath, "utf8"));
    assert.ok(isRecord(compiler));
    compiler["exclude"] = ["coverage-probe.ts"];
    writeFileSync(compilerPath, JSON.stringify(compiler));
    run(/Unowned compiler source: coverage-probe.ts/);

    delete compiler["exclude"];
    assert.ok(isRecord(compiler["compilerOptions"]));
    compiler["compilerOptions"]["strictBuiltinIteratorReturn"] = false;
    writeFileSync(compilerPath, JSON.stringify(compiler));
    run(/Compiler strict-family relaxation: strictBuiltinIteratorReturn/);
  },
);
