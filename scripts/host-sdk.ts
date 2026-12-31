// Select an existing host and its companion graph without changing installations.
import { realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

const hostPackage = process.env["PI_SDK_PACKAGE"];
if (hostPackage === undefined || hostPackage.trim().length === 0) {
  throw new Error("Set PI_SDK_PACKAGE to the host pi-coding-agent package.json");
}
// Managed Pi launchers symlink to releases with their own companion packages.
const parentURL = pathToFileURL(realpathSync(hostPackage)).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.startsWith("@earendil-works/") ||
      specifier === "typebox" ||
      specifier.startsWith("typebox/")
    ) {
      return nextResolve(specifier, { ...context, parentURL });
    }
    return nextResolve(specifier, context);
  },
});
