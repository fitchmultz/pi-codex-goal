# pi-codex-goal

## Overview

Install with `pi install npm:pi-codex-goal` on official Pi or Fitch Pi. The package ships TypeScript with relative `.ts` imports and a prompt template, with no build step. One goal is persisted in custom entries on the current Pi session branch.

Apple Silicon macOS, Linux, and Android/Termux are actively tested. Windows (`win32`) is supported on a best-effort basis and is not tested in CI. Please file an issue or open a PR if you hit a Windows bug.

## Architecture and code map

1. `extensions/index.ts` re-exports `src/index.ts`, which calls `registerGoalRuntimeController` in `src/goal-runtime-controller.ts`. Start there for lifecycle wiring.
2. `src/commands.ts` handles `/goal`; `src/tools.ts` registers `get_goal`, `create_goal` and `update_goal`. Trace state changes through `src/goal-transition.ts` and saves/restores through `src/goal-persistence.ts`.
3. `src/continuation-scheduler.ts` schedules more work. `src/goal-delivery.ts` sends it. Check `src/goal-runtime-input-context-handlers.ts` for queued input and `src/goal-accounting.ts` for time and tokens.
4. `src/recovery-machine.ts` handles recovery transitions; `src/provider-limit-auto-resume.ts` handles scheduled retries. Waiting goals can reactivate on incoming results; blocked goals need explicit resume. Complete goals never reopen.

## Documentation map

- Human: [README](README.md) for controls; [reference](docs/reference.md) for tools, budgets and recovery.
- Agent (contributor/explorer): [development](docs/development.md) for Pi probes and release checks, [quality policy](docs/quality-verification.md) and [delivery ownership evidence](docs/delivery-ownership-evidence.json).
- Agent (runtime): [create-goal prompt](prompts/create-goal.md) converts a request into an objective with completion criteria and requests replacement of an existing goal.

## Invariants and gotchas

Never leave project-local installs (`pi install -l ...`) in this repository's `.pi/settings.json`, as duplicate registrations conflict on `get_goal`, `create_goal`, and `update_goal`. Run install-path smoke checks in an isolated temp directory (passing `--approve` when loading isolated `.pi/settings.json`).

- `src/goal-delivery.ts` owns all automated follow-ups via public `sendMessage` (`customType: "pi-codex-goal"`, `display: false`, `triggerTurn: true`, `deliverAs: "followUp"`) with `{ goalId, generation, deliveryId, kind, lifecycle }` metadata; never parse user text or reintroduce marker envelopes to infer ownership.
- Per-loop `agent_end` drives guarded goal continuation (never replace it with notification-only `agent_settled`). Account assistant `input + output` tokens once from persisted `turn_end` messages rather than unappended `message_end` drafts.
- `test/package-manifest.test.ts` pins the prompt frontmatter, creation instructions and completion audit. Treat prompt edits as behavior changes.
- Follow the [Agentic Engineering Baseline](https://fitchhub.com/standards/agent-baseline.md), [Strict Oxlint and Oxfmt Engineering Standard](https://fitchhub.com/standards/oxlint-oxfmt.md), [Python Engineering Standard](https://fitchhub.com/standards/python.md), and [local adoption record](docs/quality-verification.md). Keep rules in `.oxlintrc.json`, `ruff.toml`, and `ty.toml`, not a second verifier. No inline lint directives or bulk suppressions.
- Reserve `nodeTest` for module-level registration in collected suites. Await or return nested `t.test` calls.

## Verification

- Docs: `npm run format:check` includes Markdown. For prompt contracts, run `node --test test/package-manifest.test.ts`.
- All changes: run `npm run check` before finishing (`format:check`, `lint`, `typecheck`, `policy:check`, `test`, `test:quality`, `pack:check`, `policy:python`, `lint:python`, `format:python:check`, `typecheck:python`, `test:python`, and `lint:workflows`).
- Live behavior and releases: follow the [interactive Pi checks](docs/development.md#interactive-goal-smoke-and-release-gate) in an isolated session. Docs alone need no live model calls.
