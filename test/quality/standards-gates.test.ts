import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test as nodeTest } from "node:test";

const root = resolve(import.meta.dirname, "../..");
const sizeGate = join(root, "tools/check-size.sh");
const waiverGate = join(root, "tools/check-waivers.mjs");
const recordPath = ".fitchhub/standards-record.json";

function run(cwd: string, executable: string, args: string[], ...expectedErrors: RegExp[]): void {
  const result = spawnSync(executable, args, { cwd, encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, expectedErrors.length === 0 ? 0 : 1, result.stdout + result.stderr);
  for (const error of expectedErrors) {
    assert.match(result.stderr, error);
  }
}

function initFixture(cwd: string): void {
  run(cwd, "git", ["init", "--quiet", "--template="]);
  mkdirSync(join(cwd, ".fitchhub"));
}

nodeTest(
  "the file-size gate enforces independent byte and line limits for source and tests",
  () => {
    using fixture = mkdtempDisposableSync(join(tmpdir(), "goal-size-"));
    const cwd = fixture.path;
    initFixture(cwd);
    const limits = [
      { suffix: ".ts", bytes: 48 * 1024, lines: 1000 },
      { suffix: ".test.ts", bytes: 80 * 1024, lines: 2000 },
    ];
    for (const { suffix, bytes, lines } of limits) {
      writeFileSync(join(cwd, `bytes${suffix}`), "x".repeat(bytes - 1) + "\n");
      writeFileSync(join(cwd, `lines${suffix}`), "x\n".repeat(lines));
    }
    run(cwd, "sh", [sizeGate]);

    for (const { suffix, bytes, lines } of limits) {
      writeFileSync(join(cwd, `bytes${suffix}`), "x".repeat(bytes) + "\n");
      writeFileSync(join(cwd, `lines${suffix}`), "x\n".repeat(lines + 1));
    }
    run(
      cwd,
      "sh",
      [sizeGate],
      /^bytes\.ts:/m,
      /^lines\.ts:/m,
      /^bytes\.test\.ts:/m,
      /^lines\.test\.ts:/m,
    );
  },
);

nodeTest("the file-size gate applies finite overrides and honors Git size exemptions", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "goal-size-"));
  const cwd = fixture.path;
  initFixture(cwd);
  const files = ["bytes.ts", "lines.ts"];
  const maxBytes = 50 * 1024;
  const maxLines = 1100;
  const atLimit = `${"x".repeat(maxBytes - maxLines)}${"\n".repeat(maxLines)}`;
  writeFileSync(
    join(cwd, recordPath),
    JSON.stringify({
      sizeOverrides: files.map((path) => ({
        path,
        maxBytes,
        maxLines,
        reason: "Fixture override",
      })),
    }),
  );
  for (const file of files) {
    writeFileSync(join(cwd, file), atLimit);
  }
  run(cwd, "sh", [sizeGate]);

  writeFileSync(join(cwd, "bytes.ts"), `x${atLimit}`);
  writeFileSync(join(cwd, "lines.ts"), "x\n".repeat(maxLines + 1));
  run(cwd, "sh", [sizeGate], /^bytes\.ts:/m, /^lines\.ts:/m);

  writeFileSync(join(cwd, ".gitattributes"), "*.ts size-exempt\n");
  run(cwd, "sh", [sizeGate]);
});

nodeTest("the waiver gate checks expiry, tracked paths, removal probes, and schema", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "goal-waivers-"));
  const cwd = fixture.path;
  initFixture(cwd);
  const tracked = "tracked.ts";
  writeFileSync(join(cwd, tracked), "export const tracked = true;\n");
  writeFileSync(join(cwd, "untracked.ts"), "export const untracked = true;\n");
  run(cwd, "git", ["add", "--", tracked]);
  const waiver = {
    id: "fixture-waiver",
    rule: "fixture-rule",
    scope: tracked,
    approvedBy: "fixture-owner",
    approvedAt: "2026-01-01",
    expiresOn: "2026-12-31",
    reason: "Fixture waiver",
    compensatingCheck: "Fixture check",
  };
  const override = { path: tracked, maxBytes: 50 * 1024, reason: "Fixture override" };
  const record = {
    standards: [{ slug: "fixture", version: "v1.0", url: "https://example.com/fixture" }],
    waivers: [waiver],
    sizeOverrides: [override],
  };
  const verify = (changes: Record<string, unknown>, expectedError?: RegExp) => {
    writeFileSync(join(cwd, recordPath), JSON.stringify({ ...record, ...changes }));
    run(
      cwd,
      process.execPath,
      [waiverGate, "--probe", "--today", "2026-06-01"],
      ...(expectedError === undefined ? [] : [expectedError]),
    );
  };

  verify({});
  verify({ waivers: [{ ...waiver, expiresOn: "2026-05-31" }] }, /expired on 2026-05-31/);
  verify(
    { waivers: [{ ...waiver, scope: "untracked.ts" }] },
    /scope "untracked\.ts" matches zero tracked files/,
  );
  verify(
    { sizeOverrides: [{ ...override, path: "untracked.ts" }] },
    /sizeOverrides\[0\]\.path: "untracked\.ts" is not a Git-tracked file/,
  );
  verify({ waivers: [{ ...waiver, removalCommand: "exit 0" }] }, /stale: removalCommand exited 0/);
  verify({ waivers: [{ ...waiver, removalCommand: "exit 1" }] });
  verify({ waivers: [{ ...waiver, removalCommand: "exit 2" }] }, /broken removalCommand exited 2/);
  verify({ extra: true }, /record: unexpected property "extra"/);
});
