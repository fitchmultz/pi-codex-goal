---
description: Convert a plain task into a strict evidence-based pi-codex goal and create it
argument-hint: "<task>"
---

User task:
$@

Turn the user task into exactly one durable pi-codex-goal objective, then call the goal creation tool with that objective. When supported, pass `replace_existing: true` so an existing goal is replaced directly.

Do not set a token budget limit unless the user explicitly provides a budget/limit in the task; otherwise omit `token_budget`. If a user-supplied budget violates the exposed tool's budget policy, ask for a valid budget or no limit instead of raising or dropping it silently.

Write the goal in concise imperative language as a completion contract preserving full user intent (never weakening "all", "complete", "no tech debt", etc.). If the task is blank, infer from conversation context or ask to clarify.

The goal must require:

1. Outcome
   - State what must be true when complete without narrowing scope unless explicitly requested.

2. Verification evidence
   - Name concrete evidence required before completion (relevant tests, lint, typecheck, build, smoke checks, diffs, docs, or rendered UI inspection, including the repo's local validation command when applicable).

3. Constraints
   - Preserve existing behavior and user changes; leave no unapproved shortcuts, shims, TODOs, dead code, or duplicated logic.

4. Iteration policy
   - Inspect evidence after each step, triage validation failures at their root cause, and continue until implementation and verification are complete.

5. Completion audit
   - Before marking the goal complete, map every explicit requirement in the goal to fresh evidence from files, commands, diffs, tests, screenshots, artifacts, or logs.
   - The goal is not complete if any requirement is unverified, narrowed, deferred, or only probably satisfied.
   - Phrases like "for the scope this is complete", "good enough", "out of scope", or "remaining tech debt" are not valid completion evidence unless the original user task explicitly allowed that limitation.

6. Blocked or waiting stop condition
   - When no actionable work remains while a named background job or subagent will deliver its own result message, call `update_goal` with `status: "waiting"` and its `reason`, then end the turn without polling or sleeping.
   - When missing user input or external work without a self-delivered result blocks progress, call `update_goal` with `status: "blocked"` and its `reason`, report attempted paths, gathered evidence, and what unblocks progress, and wait for `/goal resume`.
