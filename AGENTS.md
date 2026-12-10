# pi-codex-goal

Apple Silicon macOS, Linux, and Android/Termux are actively tested. Windows (`win32`) is supported on a best-effort basis and is not tested in CI. Please file an issue or open a PR if you hit a Windows bug.

Pi extension providing `/goal` and `get_goal` / `create_goal` / `update_goal`, persisted in Pi session custom entries (shipped directly as TypeScript with `.ts` relative imports and no build step).

## Local Pi install rule

On Mitch's machines, the active install is the global Git checkout at `~/.pi/agent/git/github.com/fitchmultz/pi-codex-goal`. Never leave project-local installs (`pi install -l ...`) in this repository's `.pi/settings.json`, as duplicate registrations conflict on `get_goal`, `create_goal`, and `update_goal`. Run install-path smoke checks in an isolated temp directory (passing `--approve` when loading isolated `.pi/settings.json`).

## Runtime and test invariants

- `src/goal-delivery.ts` owns all automated follow-ups via public `sendMessage` (`customType: "pi-codex-goal"`, `display: false`, `triggerTurn: true`, `deliverAs: "followUp"`) with `{ goalId, generation, deliveryId, kind, lifecycle }` metadata; never parse user text or reintroduce marker envelopes to infer ownership.
- Per-loop `agent_end` drives guarded goal continuation (never replace it with notification-only `agent_settled`). Account assistant `input + output` tokens once from persisted `turn_end` messages rather than unappended `message_end` drafts.
- Follow the [Strict Oxlint and Oxfmt Engineering Standard](https://fitchhub.com/standards/oxlint-oxfmt.md) (local Appendix B record in [`docs/quality-verification.md`](docs/quality-verification.md)). Run `npm run check` (`format:check`, `lint`, `typecheck`, `policy:check`, `test`, `test:quality`, `pack:check`) before finishing. Zero inline lint suppressions are permitted (`scripts/oxlint-suppressions-plugin.mjs`).
