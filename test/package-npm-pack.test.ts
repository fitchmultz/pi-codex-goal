import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import { isRecord } from "../src/validation.ts";
import {
  assertPackageDiscoveryAndLifecycle,
  createTempRoot,
  runIsolatedCommand,
} from "./support/package-fixture.ts";

nodeTest(
  "npm artifact discovers and executes one TypeScript goal extension without local peers",
  async () => {
    await using teardown = new AsyncDisposableStack();
    const root = createTempRoot(teardown, "pi-goal-pack-");
    // npm 11 prints an array; npm 12 prints an object keyed by package name.
    const packed: unknown = JSON.parse(
      runIsolatedCommand(
        "npm",
        [
          "pack",
          "--json",
          "--ignore-scripts",
          "--pack-destination",
          root,
          "--cache",
          join(root, "npm-cache"),
        ],
        process.cwd(),
      ),
    );
    assert.ok(Array.isArray(packed) || isRecord(packed));
    const pack: unknown = Array.isArray(packed) ? packed[0] : Object.values(packed)[0];
    assert.ok(isRecord(pack) && typeof pack["filename"] === "string");
    runIsolatedCommand("tar", ["-xzf", pack["filename"]], root);
    const packageRoot = join(root, "package");
    assert.equal(existsSync(join(packageRoot, "src", "index.ts")), true);
    assert.equal(existsSync(join(packageRoot, "test")), false);
    assert.equal(existsSync(join(packageRoot, "node_modules")), false);
    await assertPackageDiscoveryAndLifecycle(teardown, root, packageRoot);
  },
);
