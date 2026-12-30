import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../src/validation.ts";

export interface HostIdentity {
  packageDir: string;
  version: string;
  indexSha256: string;
  cliSha256: string;
  runtimeLockSha256: string;
  runtimeGraphSha256: string;
  cohort: Record<string, string>;
  companions: Record<string, string>;
  provenance: Record<string, unknown>;
}

const HOST_HASH_KEYS = [
  "indexSha256",
  "cliSha256",
  "runtimeLockSha256",
  "runtimeGraphSha256",
] as const;

interface WorkspaceModule {
  isolatedEnvironment: (root: string) => unknown;
}
interface JsonIoModule {
  readJson: (file: string) => unknown;
  sha256: (file: string) => unknown;
}
interface HostsModule {
  prepareHost: (
    directory: string,
    flavor: "official" | "fork",
    target: string,
    env: NodeJS.ProcessEnv,
  ) => unknown;
}
interface Automation {
  isolatedEnvironment: (root: string) => NodeJS.ProcessEnv;
  readJson: JsonIoModule["readJson"];
  sha256: (file: string) => string;
  prepareHost: (
    directory: string,
    flavor: "official" | "fork",
    target: string,
    env: NodeJS.ProcessEnv,
  ) => Promise<HostIdentity>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && !Array.isArray(value);
}

function isWorkspaceModule(value: unknown): value is WorkspaceModule {
  return isPlainRecord(value) && typeof value["isolatedEnvironment"] === "function";
}

function isJsonIoModule(value: unknown): value is JsonIoModule {
  return (
    isPlainRecord(value) &&
    typeof value["readJson"] === "function" &&
    typeof value["sha256"] === "function"
  );
}

function isHostsModule(value: unknown): value is HostsModule {
  return isPlainRecord(value) && typeof value["prepareHost"] === "function";
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    isRecord(value) &&
    !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === "string")
  );
}

function isHostIdentity(value: unknown): value is HostIdentity {
  return (
    isPlainRecord(value) &&
    typeof value["packageDir"] === "string" &&
    typeof value["version"] === "string" &&
    typeof value["indexSha256"] === "string" &&
    typeof value["cliSha256"] === "string" &&
    typeof value["runtimeLockSha256"] === "string" &&
    typeof value["runtimeGraphSha256"] === "string" &&
    isStringRecord(value["cohort"]) &&
    isStringRecord(value["companions"]) &&
    isPlainRecord(value["provenance"])
  );
}

export function parseJson(text: string, source: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new SyntaxError(`${source}: invalid JSON: ${error.message}`, { cause: error });
    }
    throw error;
  }
}

export function readJsonFile(file: string): unknown {
  return parseJson(readFileSync(file, "utf8"), file);
}

export function assertSafeFilename(filename: unknown, label: string): string {
  assert.ok(
    typeof filename === "string" &&
      filename.length > 0 &&
      filename !== "." &&
      filename !== ".." &&
      basename(filename) === filename &&
      !filename.includes("/") &&
      !filename.includes("\\"),
    `${label}: unsafe filename`,
  );
  return filename;
}

export function assertEqual<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new assert.AssertionError({
      actual,
      expected,
      operator: "strictEqual",
      ...(message === undefined ? {} : { message }),
    });
  }
}

export function assertDeepEqual<T>(actual: T, expected: T, message?: string): void {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new assert.AssertionError({
      actual,
      expected,
      operator: "deepStrictEqual",
      ...(message === undefined ? {} : { message }),
    });
  }
}

function verifyCandidateHost(name: "official" | "fork", receipt: unknown, host: unknown): void {
  assert.ok(isPlainRecord(receipt) && isHostIdentity(host), `Missing ${name} host identity`);
  assert.ok(typeof receipt["version"] === "string", `${name} candidate receipt lacks version`);
  assertEqual(host.version, receipt["version"], `${name} host version differs`);
  for (const key of HOST_HASH_KEYS) {
    const hash: unknown = receipt[key];
    assert.ok(typeof hash === "string", `${name} candidate receipt lacks ${key}`);
    assert.match(hash, /^[0-9a-f]{64}$/, `${name} candidate receipt lacks ${key}`);
    assertEqual(host[key], hash, `${name} host ${key} differs from candidate preparation`);
  }
  assert.ok(isStringRecord(receipt["cohort"]), `${name} candidate receipt lacks cohort`);
  assertDeepEqual(host.cohort, receipt["cohort"], `${name} host Pi cohort differs`);
  assert.ok(isStringRecord(receipt["companions"]), `${name} candidate receipt lacks companions`);
  assertDeepEqual(host.companions, receipt["companions"], `${name} host companions differ`);
  if (name === "fork") {
    const receiptProvenance = receipt["provenance"];
    assert.ok(
      isPlainRecord(receiptProvenance) && typeof receiptProvenance["ref"] === "string",
      "Fork candidate receipt lacks provenance.ref",
    );
    assert.equal(host.provenance["ref"], receiptProvenance["ref"], "Fork revision differs");
  }
}

/** Compare stable host identities across preparation and qualification workspaces. */
export function verifyCandidateHosts(expected: unknown, actual: unknown): void {
  assert.ok(isPlainRecord(expected) && isPlainRecord(actual));
  for (const name of ["official", "fork"] as const) {
    verifyCandidateHost(name, expected[name], actual[name]);
  }
}

/** Adapt the selected shared automation's JavaScript API without trusting its return values. */
export async function loadAutomation(directory: string): Promise<Automation> {
  const scripts = resolve(directory, "scripts");
  const workspace: unknown = await import(pathToFileURL(join(scripts, "workspace.mjs")).href);
  const jsonIo: unknown = await import(pathToFileURL(join(scripts, "json-io.mjs")).href);
  const hosts: unknown = await import(pathToFileURL(join(scripts, "hosts.mjs")).href);
  assert.ok(isWorkspaceModule(workspace), "Shared workspace must export isolatedEnvironment");
  assert.ok(isJsonIoModule(jsonIo), "Shared JSON I/O must export readJson and sha256");
  assert.ok(isHostsModule(hosts), "Shared automation must export prepareHost");
  return {
    readJson(file) {
      try {
        return jsonIo.readJson(file);
      } catch (error) {
        if (error instanceof SyntaxError) {
          throw new SyntaxError(`${file}: invalid JSON: ${error.message}`, { cause: error });
        }
        throw error;
      }
    },
    isolatedEnvironment(root) {
      const env = workspace.isolatedEnvironment(root);
      assert.ok(isStringRecord(env), "Shared automation must return a string environment");
      return env;
    },
    sha256(file) {
      const hash = jsonIo.sha256(file);
      assert.ok(typeof hash === "string", "Shared automation must return a SHA-256 string");
      return hash;
    },
    async prepareHost(destination, flavor, target, env) {
      const host: unknown = await hosts.prepareHost(destination, flavor, target, env);
      assert.ok(isHostIdentity(host), "Shared automation must return host identity evidence");
      return host;
    },
  };
}

export function requiredOption(value: string | undefined, name: string): string {
  assert.ok(value !== undefined && value.trim().length > 0, `Missing --${name}`);
  return value;
}

export function candidateSource(expected: string): string {
  const source = resolve(import.meta.dirname, "..");
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: source, encoding: "utf8" });
  if (git.error) {
    throw git.error;
  }
  assert.equal(git.status, 0, git.stderr);
  const actual = git.stdout.trim();
  assert.ok(actual === expected, `Expected candidate source ${expected}, checked out ${actual}`);
  return source;
}
