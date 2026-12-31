import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  LineCounter,
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  type Node,
  type Pair,
} from "yaml";
import { isRecord } from "../src/validation.ts";

const ROOT = resolve(import.meta.dirname, "..");
const WORKFLOWS_DIR = ".github/workflows";
const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const QUEUE_WORKFLOW = ".github/workflows/npm-version.yml";
// actionlint 1.7.12 does not recognize GitHub's queue: max. Keep pending release runs.
const QUEUE_MESSAGE =
  'unexpected key "queue" for "concurrency" section. expected one of "cancel-in-progress", "group"';

const COMMIT_SHA_PIN_RE = /^[^@\s]+@[0-9a-f]{40}$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const SHARED_REPOSITORY = "fitchmultz/.github";
const REUSABLE_WORKFLOW_RE =
  /^(?:\.\/|([^/]+\/[^/]+)\/)\.github\/workflows\/[^/@\s]+(?:@([0-9a-f]{40}))?$/;
const AUTOMATION_REF_EXPRESSION_RE =
  /^\$\{\{\s*(needs\.(?:resolve|plan)\.outputs|inputs)\.automation-ref\s*\}\}$/;
const DOCKER_DIGEST_PIN_RE = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;
const IMAGE_DIGEST_PIN_RE = /^[^@\s]+@sha256:[0-9a-f]{64}$/;
const SHELL_EXT_RE = /\.(?:sh|bash)$/;
const SHELL_SHEBANG_RE =
  /^#![ \t]*(?:\/usr\/bin\/env[ \t]+(?:-S[ \t]+)?)?(?:[^\s]*\/)?(?:sh|bash|dash)(?:[ \t]|$)/;

export type ActionlintDiagnostic = {
  readonly filepath: string;
  readonly line: number;
  readonly column: number;
  readonly kind: string;
  readonly message: string;
  readonly snippet?: string;
};

function scalarString(node: unknown): string | undefined {
  return isScalar(node) && typeof node.value === "string" ? node.value : undefined;
}

function mappingEntries(node: unknown): Pair<Node, Node>[] {
  return isMap(node) ? node.items.filter(isPair<Node, Node>) : [];
}

function mappingEntry(node: unknown, name: string): Pair<Node, Node> | undefined {
  return mappingEntries(node).find(({ key }) => scalarString(key) === name);
}

function inputEntry(node: unknown, name: string): Pair<Node, Node> | undefined {
  return mappingEntries(node).find(({ key }) => scalarString(key)?.toLowerCase() === name);
}

function nodeLine(lineCounter: LineCounter, node: Node): number {
  assert.ok(node.range);
  return lineCounter.linePos(node.range[0]).line;
}

function validateUsesValue(
  filePath: string,
  lineNumber: number,
  value: string,
): string | undefined {
  if (value.startsWith("./")) {
    return;
  }
  if (value.startsWith("docker://")) {
    if (DOCKER_DIGEST_PIN_RE.test(value)) {
      return;
    }
    return `${filePath}:${String(lineNumber)}: docker uses "${value}" must be pinned to a @sha256:<64-hex> digest`;
  }
  if (COMMIT_SHA_PIN_RE.test(value)) {
    return;
  }
  return `${filePath}:${String(lineNumber)}: external uses "${value}" must be pinned to a 40-char lowercase commit SHA`;
}

function validateImageValue(
  filePath: string,
  lineNumber: number,
  value: string,
): string | undefined {
  if (IMAGE_DIGEST_PIN_RE.test(value)) {
    return;
  }
  return `${filePath}:${String(lineNumber)}: container/service image "${value}" must be pinned to a @sha256:<64-hex> digest`;
}

type SharedAutomationPin = { readonly location: string; readonly sha: string };

function verifyWorkflowFilePins(
  filePath: string,
  source: string,
  sharedAutomationPins: SharedAutomationPin[],
): string[] {
  const lineCounter = new LineCounter();
  const doc = parseDocument(source, { lineCounter, prettyErrors: false });
  if (doc.errors.length > 0) {
    return doc.errors.map(
      ({ message, pos }) =>
        `${filePath}:${String(lineCounter.linePos(pos[0]).line)}: invalid workflow YAML: ${message}`,
    );
  }

  const errors: string[] = [];
  const resolveAlias = (node: Node | null | undefined): Node | null | undefined =>
    isAlias(node) ? node.resolve(doc) : node;
  const checkPin = (
    entry: Pair<Node, Node> | undefined,
    validate: typeof validateUsesValue,
  ): string | undefined => {
    if (entry === undefined) {
      return;
    }
    const value = scalarString(resolveAlias(entry.value)) ?? "";
    const error = validate(filePath, nodeLine(lineCounter, entry.key), value);
    if (error !== undefined) {
      errors.push(error);
    }
    return value;
  };
  const automationInputIsRequired = (): boolean => {
    const triggers = resolveAlias(mappingEntry(doc.contents, "on")?.value);
    const call = resolveAlias(mappingEntry(triggers, "workflow_call")?.value);
    const inputs = resolveAlias(mappingEntry(call, "inputs")?.value);
    const input = resolveAlias(inputEntry(inputs, "automation-ref")?.value);
    const required = resolveAlias(mappingEntry(input, "required")?.value);
    return isScalar(required) && required.value === true;
  };
  const checkAutomationRef = (
    key: Node,
    value: Node | null | undefined,
    kind: "local-caller" | "shared-caller" | "checkout",
  ): void => {
    const ref = scalarString(resolveAlias(value)) ?? "";
    const location = `${filePath}:${String(nodeLine(lineCounter, key))}`;
    if (COMMIT_SHA_RE.test(ref)) {
      sharedAutomationPins.push({ location, sha: ref });
      return;
    }
    const scope = AUTOMATION_REF_EXPRESSION_RE.exec(ref)?.[1];
    const label =
      kind === "checkout"
        ? `actions/checkout ref for ${SHARED_REPOSITORY}`
        : "reusable workflow with.automation-ref";
    if (scope === undefined) {
      errors.push(
        `${location}: ${label} must be a 40-char lowercase commit SHA or a supported automation-ref expression`,
      );
    } else if (kind !== "shared-caller" && scope === "inputs" && !automationInputIsRequired()) {
      errors.push(
        `${location}: ${label} may use inputs.automation-ref only for a required workflow_call input`,
      );
    }
  };
  const checkReusableWorkflow = (job: Node | null | undefined): void => {
    const uses = mappingEntry(job, "uses");
    if (uses === undefined) {
      return;
    }
    const match = REUSABLE_WORKFLOW_RE.exec(checkPin(uses, validateUsesValue) ?? "");
    if (match === null) {
      return;
    }
    const [, repository, sha] = match;
    if (repository !== undefined) {
      if (repository.toLowerCase() !== SHARED_REPOSITORY || sha === undefined) {
        return;
      }
      const location = `${filePath}:${String(nodeLine(lineCounter, uses.key))}`;
      sharedAutomationPins.push({ location, sha });
    }
    const inputs = resolveAlias(mappingEntry(job, "with")?.value);
    const ref = inputEntry(inputs, "automation-ref");
    if (ref !== undefined) {
      checkAutomationRef(
        ref.key,
        ref.value,
        repository === undefined ? "local-caller" : "shared-caller",
      );
    }
  };
  const checkSharedCheckoutRef = (step: Node | null | undefined): void => {
    const inputs = resolveAlias(mappingEntry(step, "with")?.value);
    const repository = inputEntry(inputs, "repository");
    if (
      repository === undefined ||
      scalarString(resolveAlias(repository.value))?.trim().toLowerCase() !== SHARED_REPOSITORY
    ) {
      return;
    }
    const ref = inputEntry(inputs, "ref");
    checkAutomationRef((ref ?? repository).key, ref?.value, "checkout");
  };

  const jobs = resolveAlias(mappingEntry(doc.contents, "jobs")?.value);
  for (const { value } of mappingEntries(jobs)) {
    const job = resolveAlias(value);
    checkReusableWorkflow(job);

    const container = mappingEntry(job, "container");
    const containerValue = resolveAlias(container?.value);
    checkPin(
      isMap(containerValue) ? mappingEntry(containerValue, "image") : container,
      validateImageValue,
    );

    const services = resolveAlias(mappingEntry(job, "services")?.value);
    for (const service of mappingEntries(services)) {
      checkPin(mappingEntry(resolveAlias(service.value), "image"), validateImageValue);
    }

    const steps = resolveAlias(mappingEntry(job, "steps")?.value);
    if (isSeq<Node>(steps)) {
      for (const step of steps.items) {
        const stepNode = resolveAlias(step);
        const uses = checkPin(mappingEntry(stepNode, "uses"), validateUsesValue);
        if (uses !== undefined && /^actions\/checkout@/i.test(uses)) {
          checkSharedCheckoutRef(stepNode);
        }
      }
    }
  }

  return errors;
}

export function verifyWorkflowPins(workflows: Iterable<readonly [string, string]>): string[] {
  const sharedAutomationPins: SharedAutomationPin[] = [];
  const errors: string[] = [];
  for (const [path, source] of workflows) {
    errors.push(...verifyWorkflowFilePins(path, source, sharedAutomationPins));
  }
  if (new Set(sharedAutomationPins.map(({ sha }) => sha)).size > 1) {
    const locations = sharedAutomationPins.map(({ location, sha }) => `${location}: ${sha}`);
    errors.push(
      `Shared ${SHARED_REPOSITORY} workflow and checkout refs must use the same commit SHA:\n${locations.join("\n")}`,
    );
  }
  return errors;
}

export function findTopLevelConcurrencyQueueMaxLine(source: string): number {
  const lineCounter = new LineCounter();
  const doc = parseDocument(source, { lineCounter });
  const concurrency = mappingEntry(doc.contents, "concurrency")?.value;
  const queues = mappingEntries(concurrency).filter(({ key }) => scalarString(key) === "queue");

  // Count the parsed pairs before checking parser errors to preserve the diagnostic for duplicates.
  assert.equal(
    queues.length,
    1,
    `${QUEUE_WORKFLOW} must declare exactly one top-level concurrency.queue: max entry (found ${String(queues.length)})`,
  );
  assert.equal(
    doc.errors.length,
    0,
    `${QUEUE_WORKFLOW}: ${doc.errors.map(({ message }) => message).join("\n")}`,
  );
  const queue = queues[0];
  assert.ok(queue !== undefined);
  const line = nodeLine(lineCounter, queue.key);
  assert.equal(
    scalarString(queue.value),
    "max",
    `${QUEUE_WORKFLOW}:${String(line)}: top-level concurrency.queue must be set to max`,
  );
  return line;
}

export function parseDiagnostics(stdout: string): ActionlintDiagnostic[] {
  const trimmed = stdout.trim();
  if (trimmed === "" || trimmed === "null") {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse actionlint JSON diagnostics: ${detail}`, { cause: error });
  }
  assert.ok(Array.isArray(parsed), "Expected actionlint JSON diagnostic array");
  const diagnostics: ActionlintDiagnostic[] = [];
  for (const item of parsed) {
    assert.ok(isRecord(item), "Unexpected actionlint diagnostic entry");
    const filepath = item["filepath"];
    const line = item["line"];
    const column = item["column"];
    const kind = item["kind"];
    const message = item["message"];
    const snippet = item["snippet"];
    assert.ok(
      typeof filepath === "string" &&
        typeof line === "number" &&
        typeof column === "number" &&
        typeof kind === "string" &&
        typeof message === "string",
      "Unexpected actionlint diagnostic shape",
    );
    diagnostics.push({
      filepath: filepath.replaceAll("\\", "/"),
      line,
      column,
      kind,
      message,
      ...(typeof snippet === "string" ? { snippet } : {}),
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
    diagnostic.message === QUEUE_MESSAGE
  );
}

function isRegularFile(fullPath: string): boolean {
  try {
    const stat = lstatSync(fullPath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

export function listRepoFiles(root: string): string[] {
  const result = spawnSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate", "-z"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.status, 0, `git ls-files failed: ${result.stderr.trim()}`);
  return result.stdout
    .split("\0")
    .filter((entry) => entry.length > 0 && isRegularFile(join(root, entry)))
    .sort((left, right) => left.localeCompare(right));
}

export function discoverWorkflows(repoFiles: readonly string[]): string[] {
  return repoFiles.filter((entry) => WORKFLOW_FILE_RE.test(entry));
}

function hasShellShebang(fullPath: string): boolean {
  const buffer = Buffer.alloc(256);
  const fd = openSync(fullPath, "r");
  try {
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    if (bytesRead < 2 || buffer[0] !== 0x23 || buffer[1] !== 0x21) {
      return false;
    }
    const chunk = buffer.toString("utf8", 0, bytesRead);
    const newlineIndex = chunk.indexOf("\n");
    const firstLine = newlineIndex === -1 ? chunk : chunk.slice(0, newlineIndex);
    return SHELL_SHEBANG_RE.test(firstLine.replace(/\r$/, ""));
  } finally {
    closeSync(fd);
  }
}

export function discoverShellScripts(root: string, repoFiles: readonly string[]): string[] {
  return repoFiles.filter(
    (filePath) => SHELL_EXT_RE.test(filePath) || hasShellShebang(join(root, filePath)),
  );
}

function runActionlint(root: string, workflows: readonly string[]): boolean {
  const allowedQueueLine = workflows.includes(QUEUE_WORKFLOW)
    ? findTopLevelConcurrencyQueueMaxLine(readFileSync(join(root, QUEUE_WORKFLOW), "utf8"))
    : undefined;

  const result = spawnSync(
    "actionlint",
    ["-shellcheck", "shellcheck", "-format", "{{json .}}", ...workflows],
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
  for (const diagnostic of unexpected) {
    const location = `${diagnostic.filepath}:${String(diagnostic.line)}:${String(diagnostic.column)}`;
    console.error(`${location}: ${diagnostic.message} [${diagnostic.kind}]`);
    if (diagnostic.snippet !== undefined) {
      console.error(diagnostic.snippet);
    }
  }
  return unexpected.length === 0;
}

function runShellcheckOnScripts(root: string, shellScripts: readonly string[]): boolean {
  if (shellScripts.length === 0) {
    return true;
  }
  const result = spawnSync("shellcheck", ["--", ...shellScripts], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    if (result.stdout.length > 0) {
      process.stderr.write(result.stdout);
    }
    if (result.stderr.length > 0) {
      process.stderr.write(result.stderr);
    }
    return false;
  }
  return true;
}

export function lintWorkflows(root: string): void {
  const repoFiles = listRepoFiles(root);
  const workflows = discoverWorkflows(repoFiles);
  assert.ok(workflows.length > 0, `No GitHub Actions workflows found under ${WORKFLOWS_DIR}`);

  // actionlint silently skips shellcheck integration when shellcheck is missing.
  const shellcheckProbe = spawnSync("shellcheck", ["--version"], { cwd: root, encoding: "utf8" });
  if (shellcheckProbe.error) {
    throw shellcheckProbe.error;
  }
  assert.equal(shellcheckProbe.status, 0, `shellcheck unavailable: ${shellcheckProbe.stderr}`);

  const actionlintOk = runActionlint(root, workflows);

  const pinErrors = verifyWorkflowPins(
    workflows.map((workflow) => [workflow, readFileSync(join(root, workflow), "utf8")]),
  );
  for (const pinError of pinErrors) {
    console.error(pinError);
  }

  const shellScripts = discoverShellScripts(root, repoFiles);
  const shellcheckOk = runShellcheckOnScripts(root, shellScripts);

  if (!actionlintOk || pinErrors.length > 0 || !shellcheckOk) {
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  if (process.argv.length > 2) {
    console.error(
      `scripts/lint-workflows.ts does not accept arguments: ${process.argv.slice(2).join(" ")}`,
    );
    process.exitCode = 1;
  } else {
    lintWorkflows(ROOT);
  }
}
