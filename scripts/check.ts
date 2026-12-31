import { spawn, type ChildProcess } from "node:child_process";
import { constants as osConstants } from "node:os";

export const STATIC_CHECKS: readonly string[] = [
  "format:check",
  "lint",
  "policy:check",
  "check:size",
  "check:waivers",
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

const SIGNAL_NUMBERS = new Map<string, number>(Object.entries(osConstants.signals));

function exitCodeFor(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) {
    return code;
  }
  if (signal !== null) {
    const signalNumber = SIGNAL_NUMBERS.get(signal);
    return signalNumber === undefined ? 1 : 128 + signalNumber;
  }
  return 1;
}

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

function isEsrch(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ESRCH";
}

function runCheck(name: string, npm: string, liveChildren: Set<ChildProcess>): Promise<number> {
  return new Promise((done) => {
    const args = [npm, "run", name];
    // Only Official Pi still has incompatible Node declarations. Check the selected fork in full.
    if (name === "typecheck" && process.env["PI_COMPAT_HOST"] === "fork") {
      args.push("--", "--skipLibCheck", "false");
    }
    const child = spawn(process.execPath, args, { stdio: "inherit" });
    liveChildren.add(child);
    let settled = false;
    const finish = (code: number) => {
      liveChildren.delete(child);
      if (!settled) {
        settled = true;
        done(code);
      }
    };
    child.once("error", (error) => {
      console.error(`${name}: ${error.message}`);
      finish(1);
    });
    child.once("exit", (code, signal) => {
      finish(exitCodeFor(code, signal));
    });
  });
}

if (import.meta.main) {
  const npm = process.env["npm_execpath"];
  if (npm === undefined || npm.trim().length === 0) {
    throw new Error("Run through npm run check so every gate uses the selected npm version.");
  }
  if (process.argv.length > 3) {
    throw new Error(`Unexpected extra arguments: ${process.argv.slice(3).join(" ")}`);
  }
  const selected = checksForMode(process.argv[2]);
  const liveChildren = new Set<ChildProcess>();
  const signalState: { received: "SIGINT" | "SIGTERM" | null } = { received: null };
  const forwardSignal = (signal: "SIGINT" | "SIGTERM") => {
    if (signalState.received === null) {
      signalState.received = signal;
    }
    for (const child of liveChildren) {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill(signal);
        } catch (error) {
          if (!isEsrch(error)) {
            console.error(
              `Failed to forward ${signal}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    }
  };
  const onSigInt = () => {
    forwardSignal("SIGINT");
  };
  const onSigTerm = () => {
    forwardSignal("SIGTERM");
  };
  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);
  try {
    const codes = await Promise.all(selected.map((name) => runCheck(name, npm, liveChildren)));
    if (signalState.received !== null) {
      process.exitCode = exitCodeFor(null, signalState.received);
    } else {
      process.exitCode = codes.every((code) => code === 0) ? 0 : 1;
    }
  } finally {
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
  }
}
