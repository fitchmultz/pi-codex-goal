import { test as nodeTest } from "node:test";

import {
  assertPackageDiscoveryAndLifecycle,
  copyPackageSource,
  createTempRoot,
} from "./support/package-fixture.ts";

nodeTest(
  "clean local source discovers and executes one goal extension without a build",
  async () => {
    await using teardown = new AsyncDisposableStack();
    const root = createTempRoot(teardown, "pi-goal-source-");
    await assertPackageDiscoveryAndLifecycle(teardown, root, copyPackageSource(root));
  },
);
