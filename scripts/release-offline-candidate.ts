// Qualify the prepared npm bytes against the exact selected Pi hosts, without a live provider.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isRecord } from "../src/validation.ts";
import {
  candidateSource,
  loadAutomation,
  requiredOption,
  verifyCandidateHosts,
} from "./automation.ts";
import { proveDelivery } from "./delivery-candidate-proof.ts";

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
const release = readJson(join(artifact, "release.json"));
assert.ok(isRecord(release) && isRecord(release.hosts));
assert.ok(typeof release.version === "string" && typeof release.filename === "string");
assert.equal(release.repository, values.repository, "Candidate repository differs from the caller");
assert.equal(release.name, "pi-codex-goal");
assert.equal(release.source, values["source-ref"], "Candidate source differs from the plan");
assert.equal(
  release.releaseSource,
  values["release-source"],
  "Candidate queue source differs from the plan",
);
const source = candidateSource(release.source);
const officialReceipt = release.hosts.official;
const forkReceipt = release.hosts.fork;
assert.ok(isRecord(officialReceipt) && isRecord(forkReceipt) && isRecord(forkReceipt.provenance));
assert.equal(officialReceipt.version, values["official-version"]);
assert.equal(forkReceipt.provenance.ref, values["fork-ref"]);
const tarball = join(artifact, release.filename);
assert.equal(sha256(tarball), release.sha256, "Candidate tarball differs from its receipt");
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
