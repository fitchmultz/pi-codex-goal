import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const PYTHON_SOURCE = /\.pyi?$/;
const UNITTEST_DISCOVERY = `
import json, pathlib, unittest
suite = unittest.TestLoader().discover("test", pattern="test_*.py")
files = set()
def walk(node):
    for item in node:
        if isinstance(item, unittest.TestSuite):
            walk(item)
        else:
            mod = __import__(item.__class__.__module__, fromlist=["__file__"])
            if mod.__file__:
                files.add(str(pathlib.Path(mod.__file__).resolve()))
walk(suite)
print(json.dumps(sorted(files)))
`.trim();

function runCapture(
  root: string,
  executable: string,
  args: readonly string[],
): { stdout: string; stderr: string } {
  const result = spawnSync(executable, args, { cwd: root, encoding: "utf8" });
  if (result.error) {
    throw result.error;
  }
  assert.equal(
    result.status,
    0,
    `${executable} ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`,
  );
  return { stdout: result.stdout, stderr: result.stderr };
}

function checkPythonCoverage(root: string): void {
  const inventory = [
    ...new Set(
      runCapture(root, "git", [
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
      ]).stdout.split("\0"),
    ),
  ].filter((file) => file.length > 0 && existsSync(join(root, file)));

  const pythonSources = inventory.filter((file) => PYTHON_SOURCE.test(file));
  assert.ok(pythonSources.length > 0, "Empty Python source inventory");

  const ruffCovered = new Set(
    runCapture(root, "ruff", ["check", "--show-files", "."])
      .stdout.trim()
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((file) => realpathSync(resolve(root, file))),
  );
  for (const file of pythonSources) {
    assert.ok(ruffCovered.has(realpathSync(join(root, file))), `Unowned Ruff source: ${file}`);
  }

  const tyOutput = runCapture(root, "ty", [
    "check",
    "-vv",
    "--error-on-warning",
    "--output-format",
    "concise",
  ]);
  const tyCovered = new Set<string>();
  for (const line of `${tyOutput.stdout}\n${tyOutput.stderr}`.split(/\r?\n/)) {
    const match = /Checking file '([^']+)'/.exec(line);
    if (match?.[1] !== undefined && existsSync(match[1])) {
      tyCovered.add(realpathSync(match[1]));
    }
  }
  for (const file of pythonSources) {
    assert.ok(tyCovered.has(realpathSync(join(root, file))), `Unowned ty source: ${file}`);
  }

  const pythonTests = pythonSources.filter((file) => /^test\/(?:.+\/)?test_[^/]+\.py$/.test(file));
  const discoveredRaw: unknown = JSON.parse(
    runCapture(root, "python3", ["-c", UNITTEST_DISCOVERY]).stdout,
  );
  assert.ok(
    Array.isArray(discoveredRaw) &&
      discoveredRaw.every((item): item is string => typeof item === "string"),
    "Expected discovered unittest file list",
  );
  const discovered = new Set(discoveredRaw.map((file) => realpathSync(file)));
  for (const file of pythonTests) {
    assert.ok(
      discovered.has(realpathSync(join(root, file))),
      `Uncollected Python test suite: ${file}`,
    );
  }

  console.log(
    `Python tool coverage: ${String(pythonSources.length)} files verified in Ruff and ty, ${String(pythonTests.length)} unittest suites discovered.`,
  );
}

if (import.meta.main) {
  checkPythonCoverage(ROOT);
}
