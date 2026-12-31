import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const PYTHON_SOURCE = /\.pyi?$/;
const PYTHON_TEST_SOURCE = /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/;
const TY_VERBOSE_LOG_LINE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d+ (?:TRACE|DEBUG|INFO) /;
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

function listPythonSources(root: string): string[] {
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
  return pythonSources;
}

function filterTyStderr(stderr: string): string {
  return stderr
    .split(/\r?\n/)
    .filter((line) => !TY_VERBOSE_LOG_LINE.test(line))
    .join("\n")
    .trim();
}

function parseDiscoveredUnittestFiles(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      throw new SyntaxError(`Failed to parse unittest discovery JSON output: ${error.message}`, {
        cause: error,
      });
    }
    throw error;
  }
}

function checkPythonPolicy(root: string): void {
  const pythonSources = listPythonSources(root);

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

  const pythonTests = pythonSources.filter((file) => PYTHON_TEST_SOURCE.test(file));
  assert.ok(pythonTests.length > 0, "Empty Python test inventory");
  const discoveredRaw = parseDiscoveredUnittestFiles(
    runCapture(root, "python3", ["-W", "error", "-c", UNITTEST_DISCOVERY]).stdout,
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
    `Python policy coverage: ${String(pythonSources.length)} files verified in Ruff, ${String(pythonTests.length)} unittest suites discovered.`,
  );
}

function reportTyFailure(
  stdout: string,
  stderr: string,
  status: number | null,
  signal: NodeJS.Signals | null,
): void {
  const filteredStderr = filterTyStderr(stderr);
  if (stdout.length > 0) {
    process.stdout.write(stdout);
  }
  if (filteredStderr.length > 0) {
    process.stderr.write(`${filteredStderr}\n`);
  }
  if (stdout.length === 0 && filteredStderr.length === 0) {
    process.stderr.write(`ty check failed with status ${String(status ?? signal ?? "unknown")}\n`);
  }
}

function collectTyCoveredFiles(root: string, stdout: string, stderr: string): Set<string> {
  const covered = new Set<string>();
  for (const line of `${stdout}\n${stderr}`.split(/\r?\n/)) {
    const match = /Checking file '([^']+)'/.exec(line);
    const matchedPath = match?.[1];
    if (matchedPath !== undefined) {
      const candidate = resolve(root, matchedPath);
      if (existsSync(candidate)) {
        covered.add(realpathSync(candidate));
      }
    }
  }
  return covered;
}

function checkPythonTypes(root: string): void {
  const pythonSources = listPythonSources(root);
  const result = spawnSync(
    "ty",
    ["check", "-vv", "--error-on-warning", "--output-format", "concise"],
    { cwd: root, encoding: "utf8" },
  );
  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    reportTyFailure(result.stdout, result.stderr, result.status, result.signal);
    process.exitCode = result.status ?? 1;
    return;
  }

  const tyCovered = collectTyCoveredFiles(root, result.stdout, result.stderr);
  for (const file of pythonSources) {
    assert.ok(tyCovered.has(realpathSync(join(root, file))), `Unowned ty source: ${file}`);
  }

  if (result.stdout.length > 0) {
    process.stdout.write(result.stdout);
  }
  console.log(`Python typecheck coverage: ${String(pythonSources.length)} files verified in ty.`);
}

if (import.meta.main) {
  if (process.argv.length > 3) {
    throw new Error(`Unexpected arguments to python-policy: ${process.argv.slice(3).join(" ")}`);
  }
  const mode = process.argv[2];
  if (mode === undefined) {
    checkPythonPolicy(ROOT);
  } else if (mode === "typecheck") {
    checkPythonTypes(ROOT);
  } else {
    throw new Error(`Unknown python-policy mode: ${mode}`);
  }
}
