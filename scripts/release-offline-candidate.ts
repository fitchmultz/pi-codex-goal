// Qualify the prepared npm bytes against the exact selected Pi hosts, without a live provider.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isRecord } from "../src/validation.ts";
import {
  assertEqual,
  assertSafeFilename,
  candidateSource,
  loadAutomation,
  requiredOption,
  verifyCandidateHosts,
} from "./automation.ts";
import { proveDelivery } from "./delivery-candidate-proof.ts";

interface ReleaseManifest {
  name: string;
  repository: string;
  source: string;
  releaseSource: string;
  version: string;
  filename: string;
  sha256: string;
  hosts: Record<string, unknown>;
  officialVersion: string;
  forkRef: string;
}

function requiredStringField(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  assert.ok(typeof value === "string", `${label} lacks ${key}`);
  return value;
}

function parseReleaseManifest(raw: unknown): ReleaseManifest {
  assert.ok(isRecord(raw) && !Array.isArray(raw), "release.json must be an object");
  const hosts = raw["hosts"];
  assert.ok(isRecord(hosts) && !Array.isArray(hosts), "release.json lacks hosts");
  const officialReceipt = hosts["official"];
  const forkReceipt = hosts["fork"];
  assert.ok(
    isRecord(officialReceipt) &&
      !Array.isArray(officialReceipt) &&
      isRecord(forkReceipt) &&
      !Array.isArray(forkReceipt),
    "release.json lacks host receipts",
  );
  const forkProvenance = forkReceipt["provenance"];
  assert.ok(
    isRecord(forkProvenance) && !Array.isArray(forkProvenance),
    "Fork receipt lacks provenance",
  );
  return {
    name: requiredStringField(raw, "name", "release.json"),
    repository: requiredStringField(raw, "repository", "release.json"),
    source: requiredStringField(raw, "source", "release.json"),
    releaseSource: requiredStringField(raw, "releaseSource", "release.json"),
    version: requiredStringField(raw, "version", "release.json"),
    filename: assertSafeFilename(raw["filename"], "release.json"),
    sha256: requiredStringField(raw, "sha256", "release.json"),
    hosts,
    officialVersion: requiredStringField(officialReceipt, "version", "Official receipt"),
    forkRef: requiredStringField(forkProvenance, "ref", "Fork provenance"),
  };
}

const { values: parsed } = parseArgs({
  options: {
    artifact: { type: "string" },
    "fork-artifact": { type: "string" },
    automation: { type: "string" },
    repository: { type: "string" },
    "source-ref": { type: "string" },
    "release-source": { type: "string" },
    "official-version": { type: "string" },
    "fork-ref": { type: "string" },
    output: { type: "string" },
    "skip-delivery-proof": { type: "boolean", default: false },
  },
});
const values = {
  artifact: requiredOption(parsed["artifact"], "artifact"),
  "fork-artifact": requiredOption(parsed["fork-artifact"], "fork-artifact"),
  automation: requiredOption(parsed["automation"], "automation"),
  repository: requiredOption(parsed["repository"], "repository"),
  "source-ref": requiredOption(parsed["source-ref"], "source-ref"),
  "release-source": requiredOption(parsed["release-source"], "release-source"),
  "official-version": requiredOption(parsed["official-version"], "official-version"),
  "fork-ref": requiredOption(parsed["fork-ref"], "fork-ref"),
  output: requiredOption(parsed["output"], "output"),
  "skip-delivery-proof": parsed["skip-delivery-proof"],
};
const artifact = resolve(values.artifact);
const output = resolve(values.output);
const { isolatedEnvironment, readJson, sha256, prepareHost } = await loadAutomation(
  values.automation,
);
const release = parseReleaseManifest(readJson(join(artifact, "release.json")));
assertEqual(release.repository, values.repository, "Candidate repository differs from the caller");
assert.equal(release.name, "pi-codex-goal");
assertEqual(release.source, values["source-ref"], "Candidate source differs from the plan");
assertEqual(
  release.releaseSource,
  values["release-source"],
  "Candidate queue source differs from the plan",
);
const source = candidateSource(release.source);
assertEqual(release.officialVersion, values["official-version"]);
assertEqual(release.forkRef, values["fork-ref"]);
const tarball = join(artifact, release.filename);
assertEqual(sha256(tarball), release.sha256, "Candidate tarball differs from its receipt");
mkdirSync(output, { recursive: true });
const env = isolatedEnvironment(join(output, "isolation"));
const hostRoot = join(output, "hosts");
const official = await prepareHost(
  join(hostRoot, "official"),
  "official",
  values["official-version"],
  env,
);
const fork = await prepareHost(
  join(hostRoot, "fork"),
  "fork",
  resolve(values["fork-artifact"]),
  env,
);
const hosts = { official, fork };
verifyCandidateHosts(release.hosts, hosts);

if (!values["skip-delivery-proof"]) {
  proveDelivery({
    source,
    tarball,
    version: release.version,
    hosts,
    output,
    env,
  });
}
const report = {
  source: release.source,
  releaseSource: release.releaseSource,
  candidateSha256: release.sha256,
  candidateVersion: release.version,
  hosts,
  offline: values["skip-delivery-proof"] ? "covered-by-pr-receipt" : "passed",
};
writeFileSync(join(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
