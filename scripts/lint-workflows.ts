import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRecord } from "../src/validation.ts";

const ROOT = resolve(import.meta.dirname, "..");
const WORKFLOWS_DIR = ".github/workflows";
const QUEUE_WORKFLOW = ".github/workflows/npm-version.yml";
const QUEUE_MESSAGE_PREFIX = 'unexpected key "queue" for "concurrency" section';

type ActionlintDiagnostic = {
  readonly filepath: string;
  readonly line: number;
  readonly column: number;
  readonly kind: string;
  readonly message: string;
  readonly snippet?: string;
};

function findTopLevelConcurrencyQueueMaxLine(source: string): number {
  const lines = source.split(/\r?\n/);
  let inConcurrency = false;
  let concurrencyIndent: number | undefined;
  const matches: number[] = [];

  for (const [index, line] of lines.entries()) {
    if (/^(?:concurrency|'concurrency'|"concurrency")[ \t]*:(?:[ \t]+#.*)?[ \t]*$/.test(line)) {
      inConcurrency = true;
      concurrencyIndent = undefined;
      continue;
    }
    if (!inConcurrency) {
      continue;
    }
    if (/^[ \t]*(?:#.*)?$/.test(line)) {
      continue;
    }
    if (/^[^\s#]/.test(line)) {
      inConcurrency = false;
      concurrencyIndent = undefined;
      continue;
    }
    const indentMatch = /^([ \t]+)/.exec(line);
    const indent = indentMatch?.[1]?.length ?? 0;
    concurrencyIndent ??= indent;
    if (indent !== concurrencyIndent) {
      continue;
    }
    if (/^[ \t]+(?:queue|'queue'|"queue")[ \t]*:(?:[ \t]|$)/.test(line)) {
      assert.match(
        line,
        /^[ \t]+(?:queue|'queue'|"queue")[ \t]*:[ \t]+(?:"max"|'max'|max)(?:[ \t]+#.*)?[ \t]*$/,
        `${QUEUE_WORKFLOW}:${String(index + 1)}: top-level concurrency.queue must be set to max`,
      );
      matches.push(index + 1);
    }
  }

  assert.equal(
    matches.length,
    1,
    `${QUEUE_WORKFLOW} must declare exactly one top-level concurrency.queue: max entry (found ${String(matches.length)})`,
  );
  const line = matches[0];
  assert.ok(line !== undefined);
  return line;
}

function parseDiagnostics(stdout: string): ActionlintDiagnostic[] {
  const trimmed = stdout.trim();
  if (trimmed === "" || trimmed === "null") {
    return [];
  }
  const parsed: unknown = JSON.parse(trimmed);
  assert.ok(Array.isArray(parsed), "Expected actionlint JSON diagnostic array");
  const diagnostics: ActionlintDiagnostic[] = [];
  for (const item of parsed) {
    assert.ok(
      isRecord(item) &&
        typeof item.filepath === "string" &&
        typeof item.line === "number" &&
        typeof item.column === "number" &&
        typeof item.kind === "string" &&
        typeof item.message === "string",
      "Unexpected actionlint diagnostic shape",
    );
    diagnostics.push({
      filepath: item.filepath.replaceAll("\\", "/"),
      line: item.line,
      column: item.column,
      kind: item.kind,
      message: item.message,
      ...(typeof item.snippet === "string" ? { snippet: item.snippet } : {}),
    });
  }
  return diagnostics;
}

function isAllowedQueueDiagnostic(
  diagnostic: ActionlintDiagnostic,
  allowedQueueLine: number | undefined,
): boolean {
  return (
    allowedQueueLine !== undefined &&
    diagnostic.filepath === QUEUE_WORKFLOW &&
    diagnostic.line === allowedQueueLine &&
    diagnostic.kind === "syntax-check" &&
    diagnostic.message.startsWith(QUEUE_MESSAGE_PREFIX)
  );
}

function lintWorkflows(root: string): void {
  const entries = readdirSync(join(root, WORKFLOWS_DIR), { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
    .map((entry) => `${WORKFLOWS_DIR}/${entry.name}`)
    .sort((left, right) => left.localeCompare(right));
  assert.ok(entries.length > 0, `No GitHub Actions workflows found under ${WORKFLOWS_DIR}`);

  // actionlint silently skips shellcheck integration when shellcheck is missing.
  const shellcheckProbe = spawnSync("shellcheck", ["--version"], { cwd: root, encoding: "utf8" });
  if (shellcheckProbe.error) {
    throw shellcheckProbe.error;
  }
  assert.equal(shellcheckProbe.status, 0, `shellcheck unavailable: ${shellcheckProbe.stderr}`);

  const allowedQueueLine = entries.includes(QUEUE_WORKFLOW)
    ? findTopLevelConcurrencyQueueMaxLine(readFileSync(join(root, QUEUE_WORKFLOW), "utf8"))
    : undefined;

  const result = spawnSync(
    "actionlint",
    ["-shellcheck", "shellcheck", "-format", "{{json .}}", ...entries],
    { cwd: root, encoding: "utf8" },
  );
  if (result.error) {
    throw result.error;
  }
  assert.ok(
    result.status === 0 || result.status === 1,
    `actionlint failed with status ${String(result.status)}: ${result.stderr}`,
  );

  const diagnostics = parseDiagnostics(result.stdout);
  if (result.status === 1) {
    assert.ok(
      diagnostics.length > 0,
      `actionlint exited 1 with no JSON diagnostics: ${result.stderr}`,
    );
  }
  const unexpected = diagnostics.filter(
    (diagnostic) => !isAllowedQueueDiagnostic(diagnostic, allowedQueueLine),
  );
  if (unexpected.length > 0) {
    for (const diagnostic of unexpected) {
      const location = `${diagnostic.filepath}:${String(diagnostic.line)}:${String(diagnostic.column)}`;
      console.error(`${location}: ${diagnostic.message} [${diagnostic.kind}]`);
      if (diagnostic.snippet !== undefined) {
        console.error(diagnostic.snippet);
      }
    }
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  lintWorkflows(ROOT);
}
