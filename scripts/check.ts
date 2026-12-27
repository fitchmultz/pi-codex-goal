import { spawn } from "node:child_process";

export const STATIC_CHECKS: readonly string[] = [
  "format:check",
  "lint",
  "policy:check",
  "test:quality",
  "pack:check",
];

export const RUNTIME_CHECKS: readonly string[] = ["typecheck", "test"];

export const PYTHON_CHECKS: readonly string[] = [
  "policy:python",
  "lint:python",
  "format:python:check",
  "typecheck:python",
  "test:python",
];

export const WORKFLOW_CHECKS: readonly string[] = ["lint:workflows"];

export const CHECKS: readonly string[] = [
  ...STATIC_CHECKS,
  ...RUNTIME_CHECKS,
  ...PYTHON_CHECKS,
  ...WORKFLOW_CHECKS,
];

function checksForMode(mode: string | undefined): readonly string[] {
  switch (mode) {
    case undefined:
      return CHECKS;
    case "static":
      return STATIC_CHECKS;
    case "runtime":
      return RUNTIME_CHECKS;
    case "python":
      return PYTHON_CHECKS;
    case "workflows":
      return WORKFLOW_CHECKS;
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

if (import.meta.main) {
  const npm = process.env.npm_execpath;
  if (npm === undefined) {
    throw new Error("Run through npm run check so every gate uses the selected npm version.");
  }
  const selected = checksForMode(process.argv[2]);
  const codes = await Promise.all(selected.map((name) => runCheck(name, npm)));
  process.exitCode = codes.every((code) => code === 0) ? 0 : 1;
}
