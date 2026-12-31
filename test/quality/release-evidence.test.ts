import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test as nodeTest } from "node:test";

function candidate(root: string, covered: boolean) {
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
  const tarball = join(root, "npm-candidate", filename);
  const sha256 = hash("sha256", "packed extension");
  write("npm-candidate/release.json", { source, releaseSource, version, filename, sha256, hosts });
  writeFileSync(tarball, "packed extension");
  const report = {
    source,
    releaseSource,
    candidateVersion: version,
    candidateSha256: sha256,
    hosts,
    offline: covered ? "covered-by-pr-receipt" : "passed",
  };
  const verify = (prCovered: boolean, error?: RegExp) => {
    write("goal-evidence/report.json", report);
    const script = join(import.meta.dirname, "../../scripts/release-verify-evidence.ts");
    const result = spawnSync(process.execPath, [script, "--root", root], {
      env: { ...process.env, PR_COVERED: String(prCovered) },
      encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.equal(result.status, error === undefined ? 0 : 1, result.stdout + result.stderr);
    if (error !== undefined) {
      assert.match(result.stderr, error);
    }
  };
  return { report, tarball, verify, write };
}

nodeTest(
  "only verified PR coverage can replace delivery reports, never host or candidate checks",
  () => {
    using fixture = mkdtempDisposableSync(join(tmpdir(), "goal-release-"));
    const { report, tarball, verify } = candidate(fixture.path, true);
    verify(true);
    verify(false, /covered-by-pr-receipt/);
    const original = report.hosts.fork.cliSha256;
    report.hosts.fork.cliSha256 = report.hosts.official.cliSha256;
    verify(true, /fork host cliSha256 differs/);
    report.hosts.fork.cliSha256 = original;
    appendFileSync(tarball, "changed");
    verify(true, /Candidate tarball differs/);
  },
);

nodeTest(
  "release qualification needs passing SDK and PTY reports on both hosts without coverage",
  () => {
    using fixture = mkdtempDisposableSync(join(tmpdir(), "goal-release-"));
    const { verify, write } = candidate(fixture.path, false);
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
    verify(false);
    write("goal-evidence/official/identity/report.json", []);
    verify(false, /missing identity cases/);
    write("goal-evidence/official/identity/report.json", [{ acceptancePassed: true }]);
    write("goal-evidence/fork/fullscreen/report.json", { acceptancePassed: false });
    verify(false, /fullscreen failed/);
    write("goal-evidence/fork/fullscreen/report.json", {
      acceptancePassed: true,
      restorationAttempted: true,
    });
    write("goal-evidence/official/role/report.json", { route: "custom", extraSummaries: 0 });
    verify(false, /expected role cases/);
  },
);
