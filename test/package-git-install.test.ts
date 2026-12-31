import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  assertPackageDiscoveryAndLifecycle,
  copyPackageSource,
  createTempRoot,
  runIsolatedCommand,
} from "./support/package-fixture.ts";

nodeTest(
  "Pi Git production install discovers and executes one goal extension without tsc",
  async () => {
    await using teardown = new AsyncDisposableStack();
    const root = createTempRoot(teardown, "pi-goal-git-");
    const packageRoot = copyPackageSource(root);
    // Pi clones first, then runs npm install --omit=dev (not npm install <git-url>).
    runIsolatedCommand(
      "npm",
      [
        "install",
        "--omit=dev",
        "--offline",
        "--no-audit",
        "--no-fund",
        "--cache",
        join(root, "npm-cache"),
      ],
      packageRoot,
    );
    assert.equal(existsSync(join(packageRoot, "node_modules", "typescript")), false);
    assert.equal(existsSync(join(packageRoot, "dist")), false);
    await assertPackageDiscoveryAndLifecycle(teardown, root, packageRoot);
  },
);
