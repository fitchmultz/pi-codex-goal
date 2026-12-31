# Goal reference

[Back to the README](../README.md)

## Installation options

Requires Pi 1.9.0 or later (official Pi or `fitchmultz/pi`).

Node.js 26.13.1+ (`>=26.13.1`) is tested and supported. The package's `engines.node` range (`>=24 <25 || >=26.13.1`) does not block installing on Node.js 24.x, which has no support guarantee and no Node 24 CI testing.

Apple Silicon macOS, Linux, and Android/Termux are actively tested. Windows (`win32`) is supported on a best-effort basis and is not tested in CI. Please file an issue or open a PR if you hit a Windows bug.

```sh
pi install npm:pi-codex-goal
# or current GitHub default branch:
pi install https://github.com/fitchmultz/pi-codex-goal
```

All install modes load TypeScript source (`extensions/index.ts` and `src/`) directly through Pi's loader with no build step. See [development setup](development.md#local-setup-and-policy-gates) for local checkouts and duplicate-install rules.

## User commands

See the [README controls](../README.md#control-the-work) for `/goal` subcommands.

- `/create-goal <task>` expands a plain task into a structured objective with completion checks and instructs the model to call `create_goal` with `replace_existing: true`.
- `/goal <objective>` sets an unlimited objective directly. It checks the 8,000 Unicode character limit before asking you to replace an unfinished goal. A replacement or resume prompt closes if the goal changes, you switch branches, or the session ends. Token budgets are set only via `create_goal`, not `/goal --tokens`.
- `/goal copy` copies the objective in any state (`active`, `paused`, `blocked`, `waiting`, `budgetLimited`, or `complete`).

## Model tools

In bridged MCP environments, Pi may namespace tools (e.g., `pi__get_goal`, `pi__create_goal`, `pi__update_goal`); prompt guidance instructs models to call whichever exposed name is active.

### `create_goal`

Starts a goal with `objective` and optional `token_budget`. Fails if a non-complete goal exists unless `replace_existing: true` is passed; replaces `complete` goals directly. Unknown fields are rejected by schema.

Omit `token_budget` for an unlimited goal. By default, explicit budgets must be safe integers `>= 500000` tokens (smaller values are rejected rather than clamped; existing saved goals keep their stored budgets). Configure at extension load via `PI_CODEX_GOAL_TOKEN_BUDGET_POLICY`:

```sh
PI_CODEX_GOAL_TOKEN_BUDGET_POLICY=100000000 pi   # custom positive safe-integer minimum
PI_CODEX_GOAL_TOKEN_BUDGET_POLICY=disabled pi    # reject all explicit token_budget values
```

Invalid or empty values fail extension loading; reload or restart Pi after changing the environment.

### `get_goal`

Returns the current goal state, budget, elapsed active time, and token usage.

### `update_goal`

- `status: "complete"`: Terminal after verified completion (idempotent if already complete; pause/resume/continuations never reopen it — use `/goal <objective>`, `create_goal({ replace_existing: true })`, or `/goal clear`).
- `status: "waiting"` + non-empty `reason`: Used when no actionable work remains and a named background job/subagent will deliver its own result message. Stops continuations, provider auto-resume, and active-time accrual without interrupting in-flight tools. Automatically reactivates on the next genuine user message, steering message, or external extension result (not Goal bookkeeping, compaction, or session reopen), unless paused via `/goal pause` or budget-limited.
- `status: "blocked"` + non-empty `reason`: Used when missing user input or external work without a self-delivered message prevents progress. Requires explicit `/goal resume` (ordinary user input and session reopen do not resume it; completion is rejected while blocked).

The calling assistant turn's `input + output` tokens are accounted before persisting status changes.

## Runtime, compaction, and accounting behavior

- **Token & time accounting:** Counts only completed assistant-turn `input + output` tokens while active (excluding provider cache read/write fields and host tool/compaction/branch-summary overhead) from persisted `turn_end` messages, correlating `ctx.executeTool()` child calls to their calling response once. Runtime custom-entry writes coalesce and flush at turn boundaries, compaction, budget crossings, bounded intervals, and shutdown.
- **UI surfaces:** Updates the Pi footer status and renders a single-line below-editor objective widget (terminal sequences stripped, truncated to width; hidden when complete or cleared).
- **Error & overflow recovery:** Esc/abort pauses active goals. Transient provider errors retry with bounded backoff; recognized usage limits schedule a cancellable auto-resume (`/goal resume cancel`). Context overflow triggers host compaction and resumes active goals, except automated custom messages never reset exhausted host user-overflow recovery (Goal pauses with guidance; reduce context or switch models, send a genuine user message to get native user recovery, then run `/goal resume`).
- **Custom-message delivery & Alt+Up:** All automated Goal follow-ups use hidden `pi-codex-goal` custom messages with `{ goalId, generation, deliveryId, kind, lifecycle }` details and no text markers. Stale/duplicate deliveries cancel once as inert messages. Alt+Up restores only genuine user text/images/drafts; if queue editing discards a hidden Goal delivery, an active goal schedules fresh work on `agent_end`.
- **Cache-stable compaction:** `session_before_compact` strips repetitive Goal control messages from copies of `preparation` without mutating transcripts or provider prefixes (custom summarizers loading before Goal can emit `pi.events.emit("pi-codex-goal:compaction-input", event.preparation)`). After a compaction is committed to the active branch, the first normal continuation for the pre-compaction goal refreshes with the full saved objective, completion audit, status, budget, and usage. Later continuations return to the compact prompt until another compaction commits.
