import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test as nodeTest, type TestContext } from "node:test";

function candidate(t: TestContext, covered: boolean) {
  const root = mkdtempSync(join(tmpdir(), "goal-release-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const write = (path: string, value: unknown) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
  };
  const host = (name: string) => ({
    packageDir: join(root, name),
    version: "1.0.0",
    indexSha256: hash("sha256", `${name}-index`),
    cliSha256: hash("sha256", `${name}-cli`),
    runtimeLockSha256: hash("sha256", `${name}-lock`),
    runtimeGraphSha256: hash("sha256", `${name}-graph`),
    cohort: {},
    companions: {},
    provenance: { ref: name },
  });
  const hosts = { official: host("official"), fork: host("fork") };
  const source = "candidate";
  const releaseSource = "parent";
  const version = "1.0.0";
  const filename = "candidate.tgz";
  const sha256 = hash("sha256", "packed extension");
  write("npm-candidate/release.json", { source, releaseSource, version, filename, sha256, hosts });
  writeFileSync(join(root, "npm-candidate", filename), "packed extension");
  const report = {
    source,
    releaseSource,
    candidateVersion: version,
    candidateSha256: sha256,
    hosts,
    offline: covered ? "covered-by-pr-receipt" : "passed",
  };
  const verify = (prCovered: boolean) => {
    write("goal-evidence/report.json", report);
    const script = join(import.meta.dirname, "../../scripts/release-verify-evidence.ts");
    return spawnSync(process.execPath, [script, "--root", root], {
      env: { ...process.env, PR_COVERED: String(prCovered) },
      encoding: "utf8",
    });
  };
  return { report, verify, write };
}

nodeTest(
  "only verified PR coverage can replace delivery reports, never host or candidate checks",
  (t) => {
    const { report, verify, write } = candidate(t, true);
    const result = verify(true);
    assert.equal(result.status, 0, result.stderr);
    assert.match(verify(false).stderr, /covered-by-pr-receipt/);
    const original = report.hosts.fork.cliSha256;
    report.hosts.fork.cliSha256 = report.hosts.official.cliSha256;
    assert.match(verify(true).stderr, /fork host cliSha256 differs/);
    report.hosts.fork.cliSha256 = original;
    write("npm-candidate/candidate.tgz", "changed");
    assert.match(verify(true).stderr, /Candidate tarball differs/);
  },
);

nodeTest(
  "release qualification needs passing SDK and PTY reports on both hosts without coverage",
  (t) => {
    const { verify, write } = candidate(t, false);
    for (const host of ["official", "fork"]) {
      const path = `goal-evidence/${host}`;
      write(`${path}/identity/report.json`, [{ acceptancePassed: true }]);
      write(`${path}/role/report.json`, [
        { route: "custom", extraSummaries: 0 },
        { route: "user", extraSummaries: 1 },
      ]);
      for (const proof of ["deliver", "restore", "fullscreen"]) {
        write(`${path}/${proof}/report.json`, {
          acceptancePassed: true,
          restorationAttempted: proof !== "deliver",
        });
      }
    }
    const result = verify(false);
    assert.equal(result.status, 0, result.stderr);
    write("goal-evidence/official/identity/report.json", []);
    assert.match(verify(false).stderr, /missing identity cases/);
    write("goal-evidence/official/identity/report.json", [{ acceptancePassed: true }]);
    write("goal-evidence/fork/fullscreen/report.json", { acceptancePassed: false });
    assert.match(verify(false).stderr, /fullscreen failed/);
    write("goal-evidence/fork/fullscreen/report.json", {
      acceptancePassed: true,
      restorationAttempted: true,
    });
    write("goal-evidence/official/role/report.json", { route: "custom", extraSummaries: 0 });
    assert.match(verify(false).stderr, /expected role cases/);
  },
);
