# pi-codex-goal

Give [Pi](https://pi.dev) a goal and it keeps working across turns. You can pause the work, close Pi and pick up where you left off in the same session.

![Goal flow: create a task, work in Pi, save session state, and stop at completion, pause, a blocker, or a token limit.](https://raw.githubusercontent.com/fitchmultz/pi-codex-goal/main/.github/readme/goal-workflow.png)

## Set your first goal

Use Pi 1.9 or later (official Pi or [Fitch Pi](https://github.com/fitchmultz/pi)). Node.js 26.13.1+ (`>=26.13.1`) is tested and supported. The package's `engines.node` range (`>=24 <25 || >=26.13.1`) does not block installing on Node.js 24.x, which has no support guarantee and no Node 24 CI testing.

```sh
pi install npm:pi-codex-goal
pi
```

If Pi is already open, run `/reload`. Then try this prompt:

```text
/create-goal Add CSV export to the reports page. Test the export. Document its use.
```

`/create-goal` asks Pi to turn the task into a goal with completion checks. **It replaces the previous goal**, so include any requirements you want to keep.

To use your own exact wording, type `/goal <objective>` instead. Pi asks before replacing an unfinished goal this way.

## Control the work

The line below the editor shows the current goal. Run `/goal` to see the full objective, status, active time and token usage.

- `/goal pause` stops automatic follow-ups. Press Esc to interrupt the current turn and pause the goal.
- `/goal resume` continues a paused, waiting or blocked goal.
- `/goal resume cancel` cancels a scheduled retry after a provider usage limit.
- `/goal copy` copies the objective. `/goal clear` removes the goal.

If Pi stops before finishing, check `/goal` for the reason:

- **Waiting:** a background job will report back. Its result or your next message restarts work unless you pause the goal.
- **Blocked:** Pi needs your help or an external change. Resolve the blocker, then run `/goal resume`.

A completed goal stays complete. Start a new one for additional work.

## Cost and recovery

Goals run without a token limit unless you set one. Each follow-up can incur model charges. To set a budget, include it in your `/create-goal` request. The default minimum is 500,000 tokens. Automatic follow-ups stop at the limit. The count includes assistant input and output, not cached tokens or separate maintenance calls.

Pi saves the goal through reloads, forks, history navigation and compaction. If Pi runs out of context and can't recover, reduce the context or switch models, send a message, then run `/goal resume`.

For headless use, ask the agent to use `create_goal`, `get_goal` and `update_goal`. Running `pi -p '/goal …'` can change the saved goal but exit before the work finishes.

## Compatibility

Apple Silicon macOS, Linux, and Android/Termux are actively tested. Windows (`win32`) is supported on a best-effort basis and is not tested in CI. Please file an issue or open a PR if you hit a Windows bug.

## More docs

- [Installation, budgets, tools and recovery](https://github.com/fitchmultz/pi-codex-goal/blob/main/docs/reference.md)
- [Development and release checks](https://github.com/fitchmultz/pi-codex-goal/blob/main/docs/development.md) · [Changelog](https://github.com/fitchmultz/pi-codex-goal/blob/main/CHANGELOG.md) · [MIT license](https://github.com/fitchmultz/pi-codex-goal/blob/main/LICENSE)
- **For AI agents:** see [AGENTS.md](https://github.com/fitchmultz/pi-codex-goal/blob/main/AGENTS.md) for the architecture map, invariants, and verification commands.
