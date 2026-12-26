import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isRecord } from "../src/validation.ts";
import { requiredOption, verifyCandidateHosts } from "./automation.ts";

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"));
}

function readMetadata(file: string): Record<string, unknown> {
  const value = readJson(file);
  assert.ok(isRecord(value) && !Array.isArray(value), `${file}: expected evidence object`);
  return value;
}

function verifyDelivery(directory: string): void {
  const identity = readJson(join(directory, "identity/report.json"));
  assert.ok(Array.isArray(identity) && identity.length > 0, `${directory}: missing identity cases`);
  for (const row of identity) {
    assert.ok(isRecord(row) && row.acceptancePassed === true, `${directory}: identity failed`);
  }
  const role = readJson(join(directory, "role/report.json"));
  assert.ok(Array.isArray(role), `${directory}: expected role cases`);
  assert.partialDeepStrictEqual(role, [
    { route: "custom", extraSummaries: 0 },
    { route: "user", extraSummaries: 1 },
  ]);
  for (const proof of ["deliver", "restore", "fullscreen"]) {
    const report = readMetadata(join(directory, proof, "report.json"));
    assert.equal(report.acceptancePassed, true, `${directory}: ${proof} failed`);
    assert.equal(report.restorationAttempted, proof !== "deliver", `${directory}: ${proof} mode`);
  }
}

const { values } = parseArgs({ options: { root: { type: "string" } } });
const root = requiredOption(values.root, "root");
const release = readMetadata(join(root, "npm-candidate/release.json"));
const evidence = join(root, "goal-evidence");
const report = readMetadata(join(evidence, "report.json"));
assert.ok(typeof release.filename === "string");
const hash = createHash("sha256")
  .update(readFileSync(join(root, "npm-candidate", release.filename)))
  .digest("hex");
assert.equal(hash, release.sha256, "Candidate tarball differs from its receipt");
assert.equal(report.candidateSha256, hash);
assert.ok(typeof release.source === "string" && typeof release.releaseSource === "string");
assert.equal(report.source, release.source);
assert.equal(report.releaseSource, release.releaseSource);
assert.ok(typeof release.version === "string");
assert.equal(report.candidateVersion, release.version);
verifyCandidateHosts(release.hosts, report.hosts);
const covered = process.env.PR_COVERED === "true";
assert.equal(report.offline, covered ? "covered-by-pr-receipt" : "passed");
if (!covered) {
  for (const host of ["official", "fork"]) {
    verifyDelivery(join(evidence, host));
  }
}
