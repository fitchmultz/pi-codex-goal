import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isRecord } from "../src/validation.ts";
import {
  assertEqual,
  assertSafeFilename,
  readJsonFile,
  requiredOption,
  verifyCandidateHosts,
} from "./automation.ts";

function readMetadata(file: string): Record<string, unknown> {
  const value = readJsonFile(file);
  assert.ok(isRecord(value) && !Array.isArray(value), `${file}: expected evidence object`);
  return value;
}

function requiredStringField(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  assert.ok(typeof value === "string", `${label}: missing ${key}`);
  return value;
}

function verifyDelivery(directory: string): void {
  const identity = readJsonFile(join(directory, "identity/report.json"));
  assert.ok(Array.isArray(identity) && identity.length > 0, `${directory}: missing identity cases`);
  for (const row of identity) {
    assert.ok(
      isRecord(row) && !Array.isArray(row) && row["acceptancePassed"] === true,
      `${directory}: identity failed`,
    );
  }
  const role = readJsonFile(join(directory, "role/report.json"));
  assert.ok(Array.isArray(role), `${directory}: expected role cases`);
  assert.partialDeepStrictEqual(role, [
    { route: "custom", extraSummaries: 0 },
    { route: "user", extraSummaries: 1 },
  ]);
  for (const proof of ["deliver", "restore", "fullscreen"]) {
    const report = readMetadata(join(directory, proof, "report.json"));
    assert.ok(
      typeof report["acceptancePassed"] === "boolean" && report["acceptancePassed"],
      `${directory}: ${proof} failed`,
    );
    assert.ok(typeof report["restorationAttempted"] === "boolean", `${directory}: ${proof} mode`);
    assertEqual(report["restorationAttempted"], proof !== "deliver", `${directory}: ${proof} mode`);
  }
}

const { values } = parseArgs({ options: { root: { type: "string" } } });
const root = requiredOption(values.root, "root");
const release = readMetadata(join(root, "npm-candidate/release.json"));
const evidence = join(root, "goal-evidence");
const report = readMetadata(join(evidence, "report.json"));
const releaseFilename = assertSafeFilename(release["filename"], "release.json");
const releaseSha256 = requiredStringField(release, "sha256", "release.json");
const hash = createHash("sha256")
  .update(readFileSync(join(root, "npm-candidate", releaseFilename)))
  .digest("hex");
assertEqual(hash, releaseSha256, "Candidate tarball differs from its receipt");
assertEqual(requiredStringField(report, "candidateSha256", "report.json"), hash);
const releaseSource = requiredStringField(release, "source", "release.json");
const releaseQueueSource = requiredStringField(release, "releaseSource", "release.json");
assertEqual(requiredStringField(report, "source", "report.json"), releaseSource);
assertEqual(requiredStringField(report, "releaseSource", "report.json"), releaseQueueSource);
const releaseVersion = requiredStringField(release, "version", "release.json");
assertEqual(requiredStringField(report, "candidateVersion", "report.json"), releaseVersion);
verifyCandidateHosts(release["hosts"], report["hosts"]);
const covered = process.env["PR_COVERED"] === "true";
assertEqual(
  requiredStringField(report, "offline", "report.json"),
  covered ? "covered-by-pr-receipt" : "passed",
);
if (!covered) {
  for (const host of ["official", "fork"]) {
    verifyDelivery(join(evidence, host));
  }
}
