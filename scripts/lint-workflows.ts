import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRecord } from "../src/validation.ts";

const ROOT = resolve(import.meta.dirname, "..");
const WORKFLOWS_DIR = ".github/workflows";
const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const QUEUE_WORKFLOW = ".github/workflows/npm-version.yml";
const QUEUE_MESSAGE_PREFIX = 'unexpected key "queue" for "concurrency" section';

const BLOCK_SCALAR_HEADER_RE = /^[|>](?:[+-]?[0-9]*|[0-9]+[+-]?)(?:[ \t]+#.*)?[ \t]*$/;
const SEQ_BLOCK_SCALAR_RE = /^([ \t]*)-[ \t]+[|>](?:[+-]?[0-9]*|[0-9]+[+-]?)(?:[ \t]+#.*)?[ \t]*$/;
const PLAIN_MAPPING_RE = /^([^#\s[{](?:[^:]|:(?![ \t]|$))*?)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/;
const FIRST_PARTY_WORKFLOW_MAIN_RE =
  /^fitchmultz\/\.github\/\.github\/workflows\/[A-Za-z0-9._-]+\.yml@main$/;
const COMMIT_SHA_PIN_RE = /^[^@\s]+@[0-9a-f]{40}$/;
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

type ParsedQuote = {
  readonly value: string;
  readonly end: number;
  readonly closed: boolean;
};

type MappingEntry = {
  readonly indent: number;
  readonly keyIndent: number;
  readonly key: string;
  readonly rawValue: string;
};

type FlowValue =
  | { readonly kind: "scalar"; readonly value: string }
  | { readonly kind: "map"; readonly entries: ReadonlyArray<readonly [string, FlowValue]> }
  | { readonly kind: "other" };

type FlowCursor = {
  readonly text: string;
  pos: number;
};

type PinScope =
  | { readonly kind: "container"; readonly baseIndent: number; childIndent: number | undefined }
  | {
      readonly kind: "services";
      readonly baseIndent: number;
      serviceIndent: number | undefined;
      propIndent: number | undefined;
    };

type PendingFlow = {
  readonly kind: "container" | "services";
  readonly lineNumber: number;
  buffer: string;
  depth: number;
};

type PinScanState = {
  blockIndent: number | undefined;
  quotedScalar: '"' | "'" | undefined;
  pendingFlow: PendingFlow | undefined;
  scope: PinScope | undefined;
};

function countLeadingIndent(line: string): number {
  const match = /^[ \t]*/.exec(line);
  return match?.[0].length ?? 0;
}

function unescapeDoubleQuoteChar(ch: string): string {
  switch (ch) {
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case '"':
      return '"';
    case "\\":
      return "\\";
    case "/":
      return "/";
    default:
      return ch;
  }
}

function parseDoubleQuoted(text: string, start: number): ParsedQuote {
  let out = "";
  let index = start + 1;
  while (index < text.length) {
    const ch = text[index];
    if (ch === "\\") {
      const next = text[index + 1];
      if (next === undefined) {
        out += "\\";
        index += 1;
        break;
      }
      out += unescapeDoubleQuoteChar(next);
      index += 2;
      continue;
    }
    if (ch === '"') {
      return { value: out, end: index + 1, closed: true };
    }
    out += ch ?? "";
    index += 1;
  }
  return { value: out, end: index, closed: false };
}

function parseSingleQuoted(text: string, start: number): ParsedQuote {
  let out = "";
  let index = start + 1;
  while (index < text.length) {
    const ch = text[index];
    if (ch === "'") {
      if (text[index + 1] === "'") {
        out += "'";
        index += 2;
        continue;
      }
      return { value: out, end: index + 1, closed: true };
    }
    out += ch ?? "";
    index += 1;
  }
  return { value: out, end: index, closed: false };
}

export function stripYamlScalar(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0 || trimmed.startsWith("#")) {
    return "";
  }
  if (trimmed.startsWith('"')) {
    const parsed = parseDoubleQuoted(trimmed, 0);
    if (parsed.closed && /^[ \t]*(?:#.*)?$/.test(trimmed.slice(parsed.end))) {
      return parsed.value;
    }
  }
  if (trimmed.startsWith("'")) {
    const parsed = parseSingleQuoted(trimmed, 0);
    if (parsed.closed && /^[ \t]*(?:#.*)?$/.test(trimmed.slice(parsed.end))) {
      return parsed.value;
    }
  }
  return trimmed.replace(/[ \t]+#.*$/, "").trim();
}

function hasUnclosedQuotedScalar(rawValue: string): '"' | "'" | undefined {
  const trimmed = rawValue.trim();
  if (trimmed.startsWith('"')) {
    return parseDoubleQuoted(trimmed, 0).closed ? undefined : '"';
  }
  if (trimmed.startsWith("'")) {
    return parseSingleQuoted(trimmed, 0).closed ? undefined : "'";
  }
  return undefined;
}

function lineClosesQuotedScalar(line: string, quote: '"' | "'"): boolean {
  let index = 0;
  while (index < line.length) {
    const ch = line[index];
    if (quote === '"' && ch === "\\") {
      index += 2;
      continue;
    }
    if (quote === "'" && ch === "'" && line[index + 1] === "'") {
      index += 2;
      continue;
    }
    if (ch === quote) {
      return true;
    }
    index += 1;
  }
  return false;
}

function parseMappingEntry(line: string): MappingEntry | undefined {
  const prefixMatch = /^([ \t]*)(-[ \t]+)?(.*)$/.exec(line);
  if (prefixMatch === null) {
    return undefined;
  }
  const indent = (prefixMatch[1] ?? "").length;
  const keyIndent = indent + (prefixMatch[2] ?? "").length;
  const rest = prefixMatch[3] ?? "";

  if (rest.startsWith('"') || rest.startsWith("'")) {
    const parsedKey = rest.startsWith('"')
      ? parseDoubleQuoted(rest, 0)
      : parseSingleQuoted(rest, 0);
    if (!parsedKey.closed) {
      return undefined;
    }
    const colonMatch = /^[ \t]*:(?:[ \t]*(.*))?$/.exec(rest.slice(parsedKey.end));
    if (colonMatch === null) {
      return undefined;
    }
    return { indent, keyIndent, key: parsedKey.value, rawValue: colonMatch[1] ?? "" };
  }

  const plainMatch = PLAIN_MAPPING_RE.exec(rest);
  if (plainMatch?.[1] === undefined) {
    return undefined;
  }
  return { indent, keyIndent, key: plainMatch[1], rawValue: plainMatch[2] ?? "" };
}

function skipFlowWhitespace(cursor: FlowCursor): void {
  while (cursor.pos < cursor.text.length) {
    const ch = cursor.text[cursor.pos];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      cursor.pos += 1;
      continue;
    }
    if (ch === "#") {
      while (cursor.pos < cursor.text.length && cursor.text[cursor.pos] !== "\n") {
        cursor.pos += 1;
      }
      continue;
    }
    break;
  }
}

function isFlowKeyColon(text: string, pos: number): boolean {
  if (text[pos] !== ":") {
    return false;
  }
  const next = text[pos + 1];
  return (
    next === undefined ||
    next === " " ||
    next === "\t" ||
    next === "\n" ||
    next === "\r" ||
    next === "," ||
    next === "}" ||
    next === "]" ||
    next === "{" ||
    next === "["
  );
}

function readFlowPlainScalar(cursor: FlowCursor, stopAtColon: boolean): string {
  const start = cursor.pos;
  while (cursor.pos < cursor.text.length) {
    const ch = cursor.text[cursor.pos];
    if (ch === "," || ch === "}" || ch === "]" || ch === "\n" || ch === "\r") {
      break;
    }
    if (stopAtColon && isFlowKeyColon(cursor.text, cursor.pos)) {
      break;
    }
    if (
      ch === "#" &&
      cursor.pos > start &&
      (cursor.text[cursor.pos - 1] === " " || cursor.text[cursor.pos - 1] === "\t")
    ) {
      break;
    }
    cursor.pos += 1;
  }
  return cursor.text.slice(start, cursor.pos).trim();
}

function readFlowScalar(cursor: FlowCursor, stopAtColon: boolean): string {
  skipFlowWhitespace(cursor);
  const ch = cursor.text[cursor.pos];
  if (ch === '"') {
    const parsed = parseDoubleQuoted(cursor.text, cursor.pos);
    cursor.pos = parsed.end;
    return parsed.value;
  }
  if (ch === "'") {
    const parsed = parseSingleQuoted(cursor.text, cursor.pos);
    cursor.pos = parsed.end;
    return parsed.value;
  }
  return readFlowPlainScalar(cursor, stopAtColon);
}

function skipFlowSequence(cursor: FlowCursor): void {
  let depth = 0;
  while (cursor.pos < cursor.text.length) {
    const ch = cursor.text[cursor.pos];
    if (ch === '"') {
      cursor.pos = parseDoubleQuoted(cursor.text, cursor.pos).end;
      continue;
    }
    if (ch === "'") {
      cursor.pos = parseSingleQuoted(cursor.text, cursor.pos).end;
      continue;
    }
    if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      cursor.pos += 1;
      if (depth <= 0) {
        return;
      }
      continue;
    }
    cursor.pos += 1;
  }
}

function parseFlowValue(cursor: FlowCursor): FlowValue {
  skipFlowWhitespace(cursor);
  const ch = cursor.text[cursor.pos];
  if (ch === "{") {
    return parseFlowMap(cursor);
  }
  if (ch === "[") {
    skipFlowSequence(cursor);
    return { kind: "other" };
  }
  return { kind: "scalar", value: readFlowScalar(cursor, false) };
}

function parseFlowMap(cursor: FlowCursor): Extract<FlowValue, { kind: "map" }> {
  const entries: Array<readonly [string, FlowValue]> = [];
  if (cursor.text[cursor.pos] !== "{") {
    return { kind: "map", entries };
  }
  cursor.pos += 1;
  while (cursor.pos < cursor.text.length) {
    skipFlowWhitespace(cursor);
    const ch = cursor.text[cursor.pos];
    if (ch === undefined || ch === "}") {
      cursor.pos += ch === "}" ? 1 : 0;
      break;
    }
    if (ch === ",") {
      cursor.pos += 1;
      continue;
    }
    const key = readFlowScalar(cursor, true);
    skipFlowWhitespace(cursor);
    if (cursor.text[cursor.pos] === ":") {
      cursor.pos += 1;
      entries.push([key, parseFlowValue(cursor)]);
    } else if (key.length === 0) {
      cursor.pos += 1;
    }
  }
  return { kind: "map", entries };
}

function flowBraceDelta(text: string): number {
  let delta = 0;
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (ch === '"') {
      index = parseDoubleQuoted(text, index).end;
      continue;
    }
    if (ch === "'") {
      index = parseSingleQuoted(text, index).end;
      continue;
    }
    if (ch === "#" && (index === 0 || text[index - 1] === " " || text[index - 1] === "\t")) {
      break;
    }
    if (ch === "{") {
      delta += 1;
    } else if (ch === "}") {
      delta -= 1;
    }
    index += 1;
  }
  return delta;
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
  if (FIRST_PARTY_WORKFLOW_MAIN_RE.test(value)) {
    return;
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

function validateContainerFlowMap(
  filePath: string,
  lineNumber: number,
  flowMap: Extract<FlowValue, { kind: "map" }>,
  errors: string[],
): void {
  for (const [key, value] of flowMap.entries) {
    if (key !== "image") {
      continue;
    }
    const imageValue = value.kind === "scalar" ? value.value : "";
    const error = validateImageValue(filePath, lineNumber, imageValue);
    if (error !== undefined) {
      errors.push(error);
    }
  }
}

function validateFlowMappingBlock(
  filePath: string,
  lineNumber: number,
  kind: "container" | "services",
  text: string,
  errors: string[],
): void {
  const cursor: FlowCursor = { text: text.trim(), pos: 0 };
  const parsed = parseFlowMap(cursor);
  if (kind === "container") {
    validateContainerFlowMap(filePath, lineNumber, parsed, errors);
    return;
  }
  for (const [, serviceValue] of parsed.entries) {
    if (serviceValue.kind === "map") {
      validateContainerFlowMap(filePath, lineNumber, serviceValue, errors);
    }
  }
}

function handleFlowOrBlockContainer(
  filePath: string,
  lineNumber: number,
  entry: MappingEntry,
  kind: "container" | "services",
  state: PinScanState,
  errors: string[],
): void {
  const trimmed = entry.rawValue.trim();
  if (trimmed.startsWith("{")) {
    const depth = flowBraceDelta(trimmed);
    if (depth <= 0) {
      validateFlowMappingBlock(filePath, lineNumber, kind, trimmed, errors);
    } else {
      state.pendingFlow = { kind, lineNumber, buffer: trimmed, depth };
    }
    return;
  }
  const scalar = stripYamlScalar(entry.rawValue);
  if (kind === "container" && scalar.length > 0) {
    const error = validateImageValue(filePath, lineNumber, scalar);
    if (error !== undefined) {
      errors.push(error);
    }
    return;
  }
  state.scope =
    kind === "container"
      ? { kind: "container", baseIndent: entry.keyIndent, childIndent: undefined }
      : {
          kind: "services",
          baseIndent: entry.keyIndent,
          serviceIndent: undefined,
          propIndent: undefined,
        };
}

function handlePinnedScalarValue(
  filePath: string,
  lineNumber: number,
  entry: MappingEntry,
  validator: (file: string, lineNum: number, value: string) => string | undefined,
  state: PinScanState,
  errors: string[],
): void {
  const trimmed = entry.rawValue.trim();
  if (BLOCK_SCALAR_HEADER_RE.test(trimmed)) {
    const error = validator(filePath, lineNumber, trimmed);
    if (error !== undefined) {
      errors.push(error);
    }
    state.blockIndent = entry.keyIndent;
    return;
  }
  const unclosed = hasUnclosedQuotedScalar(entry.rawValue);
  if (unclosed !== undefined) {
    const error = validator(filePath, lineNumber, trimmed);
    if (error !== undefined) {
      errors.push(error);
    }
    state.quotedScalar = unclosed;
    return;
  }
  const error = validator(filePath, lineNumber, stripYamlScalar(entry.rawValue));
  if (error !== undefined) {
    errors.push(error);
  }
}

function isDirectImageSlot(entry: MappingEntry, state: PinScanState): boolean {
  const scope = state.scope;
  if (scope === undefined) {
    return false;
  }
  if (scope.kind === "container") {
    scope.childIndent ??= entry.keyIndent;
    return entry.keyIndent === scope.childIndent && entry.key === "image";
  }
  scope.serviceIndent ??= entry.keyIndent;
  if (entry.keyIndent === scope.serviceIndent) {
    scope.propIndent = undefined;
    return false;
  }
  if (entry.keyIndent > scope.serviceIndent) {
    scope.propIndent ??= entry.keyIndent;
    return entry.keyIndent === scope.propIndent && entry.key === "image";
  }
  return false;
}

function checkWorkflowMappingEntry(
  filePath: string,
  lineNumber: number,
  entry: MappingEntry,
  state: PinScanState,
  errors: string[],
): void {
  if (entry.key === "uses") {
    handlePinnedScalarValue(filePath, lineNumber, entry, validateUsesValue, state, errors);
    return;
  }
  if (entry.key === "container" || entry.key === "services") {
    handleFlowOrBlockContainer(filePath, lineNumber, entry, entry.key, state, errors);
    return;
  }
  if (isDirectImageSlot(entry, state)) {
    handlePinnedScalarValue(filePath, lineNumber, entry, validateImageValue, state, errors);
    return;
  }
  if (
    state.scope?.kind === "services" &&
    state.scope.serviceIndent === entry.keyIndent &&
    entry.rawValue.trim().startsWith("{")
  ) {
    const trimmed = entry.rawValue.trim();
    const depth = flowBraceDelta(trimmed);
    if (depth <= 0) {
      validateFlowMappingBlock(filePath, lineNumber, "container", trimmed, errors);
    } else {
      state.pendingFlow = { kind: "container", lineNumber, buffer: trimmed, depth };
    }
    return;
  }
  if (BLOCK_SCALAR_HEADER_RE.test(entry.rawValue.trim())) {
    state.blockIndent = entry.keyIndent;
    return;
  }
  const unclosed = hasUnclosedQuotedScalar(entry.rawValue);
  if (unclosed !== undefined) {
    state.quotedScalar = unclosed;
  }
}

function consumeMultilineState(
  filePath: string,
  line: string,
  state: PinScanState,
  errors: string[],
): boolean {
  if (state.quotedScalar !== undefined) {
    if (lineClosesQuotedScalar(line, state.quotedScalar)) {
      state.quotedScalar = undefined;
    }
    return true;
  }
  if (state.pendingFlow !== undefined) {
    state.pendingFlow.buffer += `\n${line}`;
    state.pendingFlow.depth += flowBraceDelta(line);
    if (state.pendingFlow.depth <= 0) {
      const pending = state.pendingFlow;
      state.pendingFlow = undefined;
      validateFlowMappingBlock(filePath, pending.lineNumber, pending.kind, pending.buffer, errors);
    }
    return true;
  }
  return false;
}

export function verifyWorkflowPins(filePath: string, source: string): string[] {
  const errors: string[] = [];
  const state: PinScanState = {
    blockIndent: undefined,
    quotedScalar: undefined,
    pendingFlow: undefined,
    scope: undefined,
  };

  for (const [index, line] of source.split(/\r?\n/).entries()) {
    if (consumeMultilineState(filePath, line, state, errors)) {
      continue;
    }
    if (/^[ \t]*(?:#.*)?$/.test(line)) {
      continue;
    }
    const indent = countLeadingIndent(line);
    if (state.blockIndent !== undefined) {
      if (indent > state.blockIndent) {
        continue;
      }
      state.blockIndent = undefined;
    }
    if (state.scope !== undefined && indent <= state.scope.baseIndent) {
      state.scope = undefined;
    }

    const seqBlockMatch = SEQ_BLOCK_SCALAR_RE.exec(line);
    if (seqBlockMatch !== null) {
      state.blockIndent = (seqBlockMatch[1] ?? "").length;
      continue;
    }

    const entry = parseMappingEntry(line);
    if (entry !== undefined) {
      checkWorkflowMappingEntry(filePath, index + 1, entry, state, errors);
    }
  }

  return errors;
}

export function findTopLevelConcurrencyQueueMaxLine(source: string): number {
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
    if (!inConcurrency || /^[ \t]*(?:#.*)?$/.test(line)) {
      continue;
    }
    if (/^[^\s#]/.test(line)) {
      inConcurrency = false;
      concurrencyIndent = undefined;
      continue;
    }
    const indent = countLeadingIndent(line);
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
    diagnostic.message.startsWith(QUEUE_MESSAGE_PREFIX)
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

export function isShellShebang(firstLine: string): boolean {
  return SHELL_SHEBANG_RE.test(firstLine);
}

function readFirstLine(fullPath: string): string {
  const buffer = Buffer.alloc(256);
  const fd = openSync(fullPath, "r");
  try {
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    const chunk = buffer.toString("utf8", 0, bytesRead);
    const newlineIndex = chunk.indexOf("\n");
    const rawLine = newlineIndex === -1 ? chunk : chunk.slice(0, newlineIndex);
    return rawLine.replace(/\r$/, "");
  } finally {
    closeSync(fd);
  }
}

export function discoverShellScripts(root: string, repoFiles: readonly string[]): string[] {
  const scripts: string[] = [];
  for (const filePath of repoFiles) {
    if (SHELL_EXT_RE.test(filePath)) {
      scripts.push(filePath);
      continue;
    }
    const slashIndex = filePath.lastIndexOf("/");
    const baseName = slashIndex === -1 ? filePath : filePath.slice(slashIndex + 1);
    if (!baseName.includes(".") && isShellShebang(readFirstLine(join(root, filePath)))) {
      scripts.push(filePath);
    }
  }
  return scripts;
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

  const pinErrors: string[] = [];
  for (const workflow of workflows) {
    pinErrors.push(...verifyWorkflowPins(workflow, readFileSync(join(root, workflow), "utf8")));
  }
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
