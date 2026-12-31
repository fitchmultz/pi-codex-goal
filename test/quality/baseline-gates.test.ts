import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test as nodeTest, type TestContext } from "node:test";
import {
  discoverShellScripts,
  findTopLevelConcurrencyQueueMaxLine,
  verifyWorkflowPins,
} from "../../scripts/lint-workflows.ts";

const root = resolve(import.meta.dirname, "../..");
const sizeGate = join(root, "tools/check-size.sh");
const waiverGate = join(root, "tools/check-waivers.mjs");
const recordPath = ".fitchhub/standards-record.json";
const workflowPath = ".github/workflows/test.yml";

function run(cwd: string, executable: string, args: string[], expectedError?: RegExp): void {
  const result = spawnSync(executable, args, { cwd, encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, expectedError === undefined ? 0 : 1, result.stdout + result.stderr);
  if (expectedError !== undefined) {
    assert.match(result.stderr, expectedError);
  }
}

function gitFixture(t: TestContext): string {
  const cwd = mkdtempSync(join(tmpdir(), "goal-baseline-"));
  t.after(() => {
    rmSync(cwd, { recursive: true, force: true });
  });
  run(cwd, "git", ["init", "--quiet"]);
  mkdirSync(join(cwd, ".fitchhub"));
  return cwd;
}

nodeTest("the file-size gate passes on the repository", () => {
  run(root, "sh", [sizeGate]);
});

nodeTest(
  "the file-size gate enforces independent byte and line limits for source and tests",
  (t) => {
    const cwd = gitFixture(t);
    for (const { path, bytes, lines } of [
      { path: "source.ts", bytes: 48 * 1024, lines: 1000 },
      { path: "source.test.ts", bytes: 80 * 1024, lines: 2000 },
    ]) {
      const target = join(cwd, path);
      writeFileSync(target, `${"x".repeat(bytes - 1)}\n`);
      run(cwd, "sh", [sizeGate]);
      writeFileSync(target, `${"x".repeat(bytes)}\n`);
      run(
        cwd,
        "sh",
        [sizeGate],
        new RegExp(`${String(bytes + 1)} bytes \\(limit ${String(bytes)}\\), 1 lines`),
      );
      writeFileSync(target, "x\n".repeat(lines));
      run(cwd, "sh", [sizeGate]);
      writeFileSync(target, "x\n".repeat(lines + 1));
      run(
        cwd,
        "sh",
        [sizeGate],
        new RegExp(`${String(lines + 1)} lines \\(limit ${String(lines)}\\)`),
      );
      rmSync(target);
    }
  },
);

nodeTest("the file-size gate applies finite overrides and honors Git size exemptions", (t) => {
  const cwd = gitFixture(t);
  const path = "source.ts";
  const target = join(cwd, path);
  const maxBytes = 50 * 1024;
  const maxLines = 1100;
  const atLimit = `${"x".repeat(maxBytes - maxLines)}${"\n".repeat(maxLines)}`;
  writeFileSync(target, atLimit);
  run(cwd, "sh", [sizeGate], /source\.ts: .*bytes \(limit 49152\), 1100 lines \(limit 1000\)/);

  writeFileSync(
    join(cwd, recordPath),
    JSON.stringify({ sizeOverrides: [{ path, maxBytes, maxLines, reason: "Fixture override" }] }),
  );
  run(cwd, "sh", [sizeGate]);

  writeFileSync(target, `x${atLimit}`);
  run(cwd, "sh", [sizeGate], /source\.ts: 51201 bytes \(limit 51200\), 1100 lines \(limit 1100\)/);
  writeFileSync(target, "x\n".repeat(maxLines + 1));
  run(cwd, "sh", [sizeGate], /source\.ts: 2202 bytes \(limit 51200\), 1101 lines \(limit 1100\)/);

  writeFileSync(join(cwd, ".gitattributes"), `${path} size-exempt\n`);
  run(cwd, "sh", [sizeGate]);
});

nodeTest("the waiver gate validates and probes the repository record", () => {
  run(root, process.execPath, [waiverGate, "--probe"]);
});

nodeTest("the waiver gate checks expiry, tracked paths, and removal probe status", (t) => {
  const cwd = gitFixture(t);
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
    run(cwd, process.execPath, [waiverGate, "--probe", "--today", "2026-06-01"], expectedError);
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

const verifyPins = (source: string) => verifyWorkflowPins([[workflowPath, source]]);

nodeTest("workflow lint discovers shell shebangs regardless of filename", (t) => {
  const cwd = gitFixture(t);
  const files = {
    "release.tool": "#!/bin/sh\nprintf '%s\\n' ready\n",
    review: "#!/usr/bin/env -S bash -e\nprintf '%s\\n' ready\n",
    "setup.bash": "printf '%s\\n' ready\n",
    "code.py": "#!/usr/bin/env python3\n",
    "binary.dat": Buffer.from([0, 1, 2, 3]),
  };
  for (const [name, source] of Object.entries(files)) {
    writeFileSync(join(cwd, name), source);
  }
  assert.deepEqual(discoverShellScripts(cwd, Object.keys(files)), [
    "release.tool",
    "review",
    "setup.bash",
  ]);
});

nodeTest("workflow pin verification accepts local, commit SHA, and digest references", () => {
  const source = [
    "jobs:",
    "  shared:",
    `    uses: fitchmultz/.github/.github/workflows/release.yml@${"a".repeat(40)}`,
    "  test:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    `      - uses: actions/checkout@${"a".repeat(40)}`,
    "      - uses: ./.github/actions/check",
    `      - uses: docker://alpine@sha256:${"b".repeat(64)}`,
  ].join("\n");
  assert.deepEqual(verifyPins(source), []);
});

function checkoutSource(
  ref: string | undefined,
  repository = '"  FitchMultz/.GitHub  "',
  action = "Actions/Checkout",
): string {
  return [
    "jobs:",
    "  test:",
    "    steps:",
    `      - uses: ${action}@${"c".repeat(40)}`,
    "        with:",
    `          Repository: ${repository}`,
    ...(ref === undefined ? [] : [`          Ref: ${ref}`]),
  ].join("\n");
}

nodeTest("shared reusable workflows and checkouts use one automation commit across files", () => {
  const versionPath = ".github/workflows/npm-version.yml";
  const releasePath = ".github/workflows/npm-release.yml";
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  const sources = (planSha: string, checkoutRef = first) =>
    [
      [
        versionPath,
        [
          "jobs:",
          `  bump: { uses: FitchMultz/.GitHub/.github/workflows/bump.yml@${first} }`,
          `  other: { uses: fitchmultz/.github/.github/Workflows/other.yml@${second} }`,
        ].join("\n"),
      ],
      [
        releasePath,
        `jobs: { plan: { uses: fitchmultz/.github/.github/workflows/plan.yml@${planSha} } }`,
      ],
      [workflowPath, checkoutSource(checkoutRef)],
    ] as const;

  assert.deepEqual(verifyWorkflowPins(sources(first)), []);
  const message =
    "Shared fitchmultz/.github workflow and checkout refs must use the same commit SHA:";
  assert.deepEqual(verifyWorkflowPins(sources(first, second)), [
    `${message}\n${versionPath}:2: ${first}\n${releasePath}:1: ${first}\n${workflowPath}:7: ${second}`,
  ]);
  assert.deepEqual(verifyWorkflowPins(sources(second)), [
    `${message}\n${versionPath}:2: ${first}\n${releasePath}:1: ${second}\n${workflowPath}:7: ${first}`,
  ]);
  for (const ref of [
    "${{ needs.resolve.outputs.automation-ref }}",
    "${{ needs.plan.outputs.automation-ref }}",
  ]) {
    assert.deepEqual(verifyWorkflowPins(sources(first, ref)), []);
  }
});

nodeTest("shared checkouts require an explicit automation ref", () => {
  for (const ref of [
    undefined,
    "main",
    "a".repeat(39),
    "A".repeat(40),
    "${{ inputs.automation-ref || github.sha }}",
  ]) {
    const errors = verifyPins(checkoutSource(ref));
    assert.equal(errors.length, 1, `ref ${String(ref)}: ${errors.join("\n")}`);
    assert.match(errors[0] ?? "", /:[67]: .*ref.*40-char lowercase commit SHA/);
  }
  assert.deepEqual(verifyPins(checkoutSource("main", "third-party/project")), []);
  assert.deepEqual(
    verifyPins(checkoutSource("main", "FitchMultz/.GitHub", "actions/checkout/other")),
    [],
  );
});

nodeTest("shared checkouts cannot use an optional workflow input as the automation ref", () => {
  const source = [
    "on:",
    "  pull_request:",
    "  workflow_call:",
    "    inputs:",
    "      automation-ref: { type: string, default: '' }",
    checkoutSource("${{ inputs.automation-ref }}"),
  ].join("\n");
  assert.match(verifyPins(source).join("\n"), /:12: .*checkout ref.*required workflow_call input/);
});

nodeTest("reusable workflow caller inputs stay aligned with the shared automation commit", () => {
  const current = "a".repeat(40);
  const stale = "b".repeat(40);
  const qualificationPath = ".github/workflows/release-qualification.yml";
  const callee = [
    "on:",
    "  workflow_call:",
    "    inputs:",
    "      automation-ref: { required: true, type: string }",
    checkoutSource("${{ inputs.automation-ref }}"),
  ].join("\n");
  const verifyCaller = (target: string, input: string, inputName = "automation-ref") =>
    verifyWorkflowPins([
      [
        workflowPath,
        [
          "on:",
          "  workflow_call:",
          "    inputs: { automation-ref: { type: string, default: '' } }",
          "jobs:",
          `  plan: { uses: fitchmultz/.github/.github/workflows/plan.yml@${current} }`,
          "  qualify:",
          "    needs: plan",
          `    uses: ${target}`,
          "    with:",
          `      ${inputName}: ${input}`,
          "  other:",
          `    steps: [{ uses: third-party/action@${current}, with: { automation-ref: main } }]`,
          "  resolve:",
          `    uses: fitchmultz/.github/.github/workflows/resolve-hosts.yml@${current}`,
          "    with:",
          "      automation-ref: ${{ inputs.automation-ref }}",
        ].join("\n"),
      ],
      [qualificationPath, callee],
    ]);
  for (const target of [
    `./${qualificationPath}`,
    `FitchMultz/.GitHub/.github/workflows/qualify.yml@${current}`,
  ]) {
    assert.deepEqual(verifyCaller(target, `"${current}"`), []);
    for (const name of ["automation-ref", "AUTOMATION-REF"]) {
      const errors = verifyCaller(target, `"${stale}"`, name);
      assert.equal(errors.length, 1, `${target} ${name}: ${errors.join("\n")}`);
      assert.match(errors[0] ?? "", new RegExp(`:10: ${stale}`));
    }
    assert.deepEqual(verifyCaller(target, "${{ needs.plan.outputs.automation-ref }}"), []);
    assert.match(
      verifyCaller(target, "main").join("\n"),
      /:10: .*automation-ref.*lowercase commit SHA/,
    );
  }
  const optionalInput = "${{ inputs.automation-ref }}";
  assert.match(
    verifyCaller(`./${qualificationPath}`, optionalInput).join("\n"),
    /:10: .*automation-ref.*required workflow_call input/,
  );
  assert.deepEqual(
    verifyCaller(`FitchMultz/.GitHub/.github/workflows/qualify.yml@${current}`, optionalInput),
    [],
  );
  assert.deepEqual(
    verifyCaller(`third-party/project/.github/workflows/qualify.yml@${current}`, "main"),
    [],
  );
});

nodeTest("workflow pin verification rejects mutable refs and unpinned container images", () => {
  const source = [
    "jobs:",
    "  shared:",
    "    uses: fitchmultz/.github/.github/workflows/release.yml@main",
    "  third-party:",
    "    uses: third-party/project/.github/workflows/release.yml@main",
    "  test:",
    "    runs-on: ubuntu-latest",
    "    container:",
    "      image: alpine:3",
    "    steps:",
    "      - uses: actions/checkout@v4",
  ].join("\n");
  const errors = verifyPins(source);
  assert.equal(errors.length, 4, errors.join("\n"));
  assert.match(errors.join("\n"), /fitchmultz\/\.github.*@main.*commit SHA/);
  assert.match(errors.join("\n"), /third-party\/project.*@main.*commit SHA/);
  assert.match(errors.join("\n"), /container\/service image "alpine:3".*@sha256/);
  assert.match(errors.join("\n"), /actions\/checkout@v4.*commit SHA/);
});

nodeTest("workflow pin verification checks uses in flow-style step maps and sequences", () => {
  const blockSteps = "jobs:\n  test:\n    steps:\n";
  assert.deepEqual(verifyPins(`${blockSteps}      - { uses: actions/checkout@v4 }\n`), [
    `${workflowPath}:4: external uses "actions/checkout@v4" must be pinned to a 40-char lowercase commit SHA`,
  ]);
  assert.deepEqual(verifyPins("jobs:\n  test:\n    steps: [{ uses: actions/checkout@v4 }]\n"), [
    `${workflowPath}:3: external uses "actions/checkout@v4" must be pinned to a 40-char lowercase commit SHA`,
  ]);
  assert.deepEqual(
    verifyPins(
      `${blockSteps}      - { uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 }\n`,
    ),
    [],
  );
});

nodeTest("workflow pin verification resolves aliases and rejects malformed YAML", () => {
  const source = [
    'env: { CHECKOUT: &checkout "actions/checkout@v4" }',
    "jobs:",
    "  test:",
    "    steps: [{ uses: *checkout }]",
  ].join("\n");
  assert.deepEqual(verifyPins(source), [
    `${workflowPath}:4: external uses "actions/checkout@v4" must be pinned to a 40-char lowercase commit SHA`,
  ]);

  const errors = verifyPins("jobs: { test: { steps: [");
  assert.ok(errors.length > 0);
  assert.match(errors[0] ?? "", /:1: invalid workflow YAML:/);
});

nodeTest("workflow pin verification checks flow mappings, block scalars, and image depth", () => {
  const digest = `sha256:${"b".repeat(64)}`;
  const sha = "a".repeat(40);

  // Flow mappings on services and container are parsed and checked at direct image depth.
  const unpinnedServiceFlow = verifyPins(
    "jobs:\n  test:\n    services: { db: { image: postgres:16 } }\n",
  );
  assert.equal(unpinnedServiceFlow.length, 1, unpinnedServiceFlow.join("\n"));
  assert.match(unpinnedServiceFlow[0] ?? "", /image "postgres:16".*@sha256/);

  assert.deepEqual(
    verifyPins(`jobs:\n  test:\n    container: { image: alpine@${digest}, env: { image: foo } }\n`),
    [],
  );

  // Block-scalar and bare multiline uses: are rejected rather than silently skipped.
  const foldedUsesErrors = verifyPins(
    "jobs:\n  test:\n    steps:\n      - uses: >-\n          actions/checkout@v4\n",
  );
  assert.equal(foldedUsesErrors.length, 1, foldedUsesErrors.join("\n"));
  assert.match(foldedUsesErrors[0] ?? "", /external uses "actions\/checkout@v4"/);

  const bareUsesErrors = verifyPins(
    "jobs:\n  test:\n    steps:\n      - uses:\n          actions/checkout@v4\n",
  );
  assert.equal(bareUsesErrors.length, 1, bareUsesErrors.join("\n"));
  assert.match(bareUsesErrors[0] ?? "", /external uses "actions\/checkout@v4"/);

  // Digit-first block scalar indicators, colon-bearing keys, and multiline quoted strings are skipped.
  const allowedScalars = [
    "jobs:",
    "  test:",
    `    container:`,
    `      image: alpine@${digest}`,
    "      env:",
    "        image: foo",
    "    services:",
    "      db:",
    `        image: postgres@${digest}`,
    "        env:",
    "          image: bar",
    "    steps:",
    `      - uses: actions/checkout@${sha}`,
    "      - name: digit-first block scalar",
    "        run: |2-",
    "          uses: actions/checkout@v4",
    "      - name: colon key and multiline quotes",
    "        env:",
    "          foo:bar: |",
    "            uses: actions/checkout@v4",
    '          DOUBLE: "line1',
    '            \\"uses: actions/checkout@v4\\"',
    '            line3"',
    "          SINGLE: 'line1",
    "            uses: actions/checkout@v4",
    "            it''s done'",
    "        run: echo ok",
  ].join("\n");
  assert.deepEqual(verifyPins(allowedScalars), []);

  const quotedCommentPins = [
    "jobs:",
    "  test:",
    "    steps:",
    `      - uses: "actions/checkout@${sha}" # v7.0.1`,
    `      - uses: 'actions/setup-node@${sha}' # v7.2.0`,
    '      - uses: "actions/checkout@v4" # unpinned tag',
  ].join("\n");
  const quotedErrors = verifyPins(quotedCommentPins);
  assert.equal(quotedErrors.length, 1, quotedErrors.join("\n"));
  assert.match(quotedErrors[0] ?? "", /:6: external uses "actions\/checkout@v4"/);
  const commentContainerErrors = verifyPins(
    "jobs:\n  test:\n    container: # comment\n      image: alpine:3\n",
  );
  assert.equal(commentContainerErrors.length, 1, commentContainerErrors.join("\n"));
  assert.match(commentContainerErrors[0] ?? "", /image "alpine:3"/);
});

nodeTest(
  "workflow queue verification requires exactly one top-level concurrency.queue: max",
  () => {
    const nested = "jobs:\n  test:\n    concurrency:\n      queue: max\n";
    assert.equal(findTopLevelConcurrencyQueueMaxLine(`concurrency:\n  queue: max\n${nested}`), 2);
    assert.equal(
      findTopLevelConcurrencyQueueMaxLine(`${nested}concurrency: { queue: "max" }\n`),
      5,
    );
    assert.throws(() => findTopLevelConcurrencyQueueMaxLine(nested), /found 0/);
    assert.throws(
      () => findTopLevelConcurrencyQueueMaxLine("concurrency:\n  queue: max\n  queue: max\n"),
      /found 2/,
    );
    assert.throws(
      () => findTopLevelConcurrencyQueueMaxLine("concurrency:\n  queue: false\n"),
      /:2: top-level concurrency\.queue must be set to max/,
    );
  },
);
