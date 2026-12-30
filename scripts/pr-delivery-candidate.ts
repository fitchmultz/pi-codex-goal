// Pack the pull-request source and run delivery proofs without publishing or a live provider.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isRecord } from "../src/validation.ts";
import {
  assertEqual,
  assertSafeFilename,
  candidateSource,
  loadAutomation,
  parseJson,
  requiredOption,
} from "./automation.ts";
import { proveDelivery } from "./delivery-candidate-proof.ts";

function packEntries(data: unknown): unknown[] {
  if (Array.isArray(data)) {
    return data;
  }
  if (isRecord(data)) {
    return Object.values(data);
  }
  return [];
}

const { values: parsed } = parseArgs({
  options: {
    automation: { type: "string" },
    "fork-artifact": { type: "string" },
    "source-ref": { type: "string" },
    "official-version": { type: "string" },
    "fork-ref": { type: "string" },
    output: { type: "string" },
  },
});
const values = {
  automation: requiredOption(parsed["automation"], "automation"),
  "fork-artifact": requiredOption(parsed["fork-artifact"], "fork-artifact"),
  "source-ref": requiredOption(parsed["source-ref"], "source-ref"),
  "official-version": requiredOption(parsed["official-version"], "official-version"),
  "fork-ref": requiredOption(parsed["fork-ref"], "fork-ref"),
  output: requiredOption(parsed["output"], "output"),
};
const source = candidateSource(values["source-ref"]);
const output = resolve(values.output);
const { isolatedEnvironment, readJson, sha256, prepareHost } = await loadAutomation(
  values.automation,
);
mkdirSync(output, { recursive: false });
const env = isolatedEnvironment(join(output, "isolation"));
const official = await prepareHost(
  join(output, "hosts/official"),
  "official",
  values["official-version"],
  env,
);
const fork = await prepareHost(
  join(output, "hosts/fork"),
  "fork",
  resolve(values["fork-artifact"]),
  env,
);
assert.ok(typeof fork.provenance["ref"] === "string", "Fork host lacks provenance.ref");
assertEqual(fork.provenance["ref"], values["fork-ref"]);
const manifest = readJson(join(source, "package.json"));
assert.ok(isRecord(manifest) && !Array.isArray(manifest), "package.json must be an object");
const manifestName = manifest["name"];
const manifestVersion = manifest["version"];
assert.ok(
  typeof manifestName === "string" && typeof manifestVersion === "string",
  "package.json must specify string name and version",
);
assert.equal(manifestName, "pi-codex-goal");
const destination = join(output, "tarball");
mkdirSync(destination);
const packed = spawnSync(
  "npm",
  ["pack", "--json", "--ignore-scripts", "--pack-destination", destination],
  { cwd: source, env, encoding: "utf8" },
);
writeFileSync(join(output, "pack.log"), `${packed.stdout}\n${packed.stderr}`);
if (packed.error) {
  throw packed.error;
}
assert.equal(packed.status, 0, "Could not pack pull-request source");
const data = parseJson(packed.stdout, "npm pack --json");
const entries = packEntries(data);
assert.equal(entries.length, 1);
const [entry] = entries;
assert.ok(isRecord(entry) && !Array.isArray(entry), "npm pack entry must be an object");
const entryFilename = assertSafeFilename(entry["filename"], "npm pack entry");
const entryName = entry["name"];
const entryVersion = entry["version"];
assert.ok(
  typeof entryName === "string" && typeof entryVersion === "string",
  "npm pack entry must specify string name and version",
);
assertEqual(entryName, manifestName);
assertEqual(entryVersion, manifestVersion);
const tarball = join(destination, entryFilename);
const hash = sha256(tarball);
proveDelivery({
  source,
  tarball,
  version: manifestVersion,
  hosts: { official, fork },
  output,
  env,
});
assert.ok(sha256(tarball) === hash, "Pull-request tarball changed during qualification");
const report = {
  source: values["source-ref"],
  candidateSha256: hash,
  candidateVersion: manifestVersion,
  hosts: { official, fork },
  offline: "passed",
};
writeFileSync(join(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
