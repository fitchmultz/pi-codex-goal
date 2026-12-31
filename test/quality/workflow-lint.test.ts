import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as nodeTest } from "node:test";
import {
  discoverShellScripts,
  findTopLevelConcurrencyQueueMaxLine,
  verifyWorkflowPins,
} from "../../scripts/lint-workflows.ts";

const sha = "a".repeat(40);
const digest = `sha256:${"b".repeat(64)}`;
const verifyPins = (source: string) => verifyWorkflowPins([[".github/workflows/test.yml", source]]);

nodeTest("workflow lint finds shell scripts by shebang as well as extension", () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "goal-workflow-lint-"));
  const files = {
    "release.tool": "#!/bin/sh\n",
    review: "#!/usr/bin/env -S bash -e\n",
    "setup.bash": "printf '%s\\n' ready\n",
    "code.py": "#!/usr/bin/env python3\n",
    "binary.dat": Buffer.from([0, 1, 2, 3]),
  };
  for (const [name, source] of Object.entries(files)) {
    writeFileSync(join(fixture.path, name), source);
  }
  assert.deepEqual(discoverShellScripts(fixture.path, Object.keys(files)), [
    "release.tool",
    "review",
    "setup.bash",
  ]);
});

nodeTest(
  "workflow pins allow local actions, commits, and digests without inspecting script text",
  () => {
    assert.deepEqual(
      verifyPins(`jobs:
  shared:
    uses: fitchmultz/.github/.github/workflows/release.yml@${sha}
  test:
    container: { image: alpine@${digest}, env: { image: label } }
    services:
      db:
        image: postgres@${digest}
    steps:
      - { uses: 'actions/checkout@${sha}' } # reviewed version
      - uses: ./.github/actions/check
      - uses: docker://alpine@${digest}
      - run: |2-
          printf '%s\\n' 'uses: actions/checkout@v4'
`),
      [],
    );
  },
);

nodeTest("workflow lint rejects mutable external actions, reusable workflows, and images", () => {
  const errors = verifyPins(`jobs:
  shared:
    uses: fitchmultz/.github/.github/workflows/release.yml@main
  third-party:
    uses: third-party/project/.github/workflows/release.yml@main
  test:
    container: alpine:3
    services: { db: { image: postgres:16 } }
    steps: [{ uses: actions/checkout@v4 }, { uses: docker://busybox:1 }]
`);
  assert.equal(errors.length, 6, errors.join("\n"));
  const report = errors.join("\n");
  assert.match(report, /fitchmultz\/\.github.*@main.*commit SHA/);
  assert.match(report, /third-party\/project.*@main.*commit SHA/);
  assert.match(report, /actions\/checkout@v4.*commit SHA/);
  for (const image of ["alpine:3", "postgres:16", "docker://busybox:1"]) {
    assert.match(report, new RegExp(`"${image}".*@sha256`));
  }
});

nodeTest("YAML aliases and block scalars cannot hide mutable pins", () => {
  const errors = verifyPins(`env: { CHECKOUT: &checkout "actions/checkout@v4" }
jobs:
  test:
    steps:
      - uses: *checkout
      - uses: >-
          actions/setup-node@v4
`);
  assert.equal(errors.length, 2, errors.join("\n"));
  assert.match(errors.join("\n"), /actions\/checkout@v4.*commit SHA/);
  assert.match(errors.join("\n"), /actions\/setup-node@v4.*commit SHA/);
  assert.match(verifyPins("jobs: { test: { steps: [").join("\n"), /invalid workflow YAML/);
});

nodeTest("the actionlint exception targets exactly one top-level concurrency.queue: max", () => {
  const nested = "jobs:\n  test:\n    concurrency:\n      queue: max\n";
  assert.equal(findTopLevelConcurrencyQueueMaxLine(`${nested}concurrency: { queue: "max" }\n`), 5);
  assert.throws(() => findTopLevelConcurrencyQueueMaxLine(nested), /found 0/);
  assert.throws(
    () => findTopLevelConcurrencyQueueMaxLine("concurrency:\n  queue: max\n  queue: max\n"),
    /found 2/,
  );
  assert.throws(
    () => findTopLevelConcurrencyQueueMaxLine("concurrency:\n  queue: false\n"),
    /top-level concurrency\.queue must be set to max/,
  );
});
