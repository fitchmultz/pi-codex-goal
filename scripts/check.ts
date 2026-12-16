import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STATIC_CHECKS: readonly string[] = [
  "format:check",
  "lint",
  "policy:check",
  "test:quality",
  "pack:check",
];

export const RUNTIME_CHECKS: readonly string[] = ["typecheck", "test"];

export const CHECKS: readonly string[] = [
  "format:check",
  "lint",
  "typecheck",
  "policy:check",
  "test",
  "test:quality",
  "pack:check",
];

function checksForMode(mode: string | undefined): readonly string[] {
  switch (mode) {
    case undefined:
      return CHECKS;
    case "static":
      return STATIC_CHECKS;
    case "runtime":
      return RUNTIME_CHECKS;
    default:
      throw new Error(`Unknown check mode: ${mode}`);
  }
}

function runCheck(name: string, npm: string): Promise<number> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [npm, "run", name], { stdio: "inherit" });
    child.once("error", (error) => {
      console.error(`${name}: ${error.message}`);
      done(1);
    });
    child.once("exit", (code) => {
      done(code ?? 1);
    });
  });
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "")) {
  const npm = process.env.npm_execpath;
  if (npm === undefined) {
    throw new Error("Run through npm run check so every gate uses the selected npm version.");
  }
  const selected = checksForMode(process.argv[2]);
  const codes = await Promise.all(selected.map((name) => runCheck(name, npm)));
  process.exitCode = codes.every((code) => code === 0) ? 0 : 1;
}
