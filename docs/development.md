# Development and release checks

[Back to the README](../README.md)

## Local setup and policy gates

Requires Node.js `>=24.22.3 <25 || >=26.13.1` and the `npm` version in `packageManager`:

```sh
npm ci --ignore-scripts
npm run check
```

`npm run check` (also `check:compat` and `prepublishOnly`) runs independent checks and fails if any fail. CI splits the same checks into two lanes:

- `npm run check:static` runs `format:check`, type-aware `lint`, `policy:check`, `test:quality` (`test/quality/*.test.ts`) and `pack:check` once.
- `npm run check:runtime` runs `typecheck` and `test` (`test/*.test.ts`) for each Pi host.

The [policy CLI](../scripts/quality-policy.ts) compares Git source paths with the native lint and compiler file lists, checks effective options and verifies gate wiring. The [Oxlint plugin](../scripts/oxlint-suppressions-plugin.mjs) rejects inline disables, compiler escapes missed by native lint and production imports from `test/`. See the [adoption record](quality-verification.md) for profiles, verification and the compaction exception.

Run tests with an empty HOME/agent profile and a short `TMPDIR` outside your home tree. Keep host-supplied runtime packages in both optional `*` `peerDependencies` and pinned `devDependencies`. When testing local checkout installs, install in only one Pi config scope at a time (see [AGENTS.md](../AGENTS.md)).

## Native delivery, compaction, and PTY probes

`test/native-delivery.test.ts`, `test/native-recovery-compaction.test.ts`, `test/native-waiting-blocked.test.ts`, `test/provider-context.test.ts`, `test/goal-compaction.test.ts`, and `test/goal-runtime-status.test.ts` cover custom-message delivery ownership, unchanged provider prefixes, post-compaction one-shot objective refresh, and single-row terminal-sanitized objective rendering (`stripTerminalSequences()` + `truncateToWidth()`).

To run the standalone host-bound delivery and PTY probes against an installed `pi-coding-agent` directory (`HOST`) without touching live settings:

```sh
PI_SDK_PACKAGE="$HOST/package.json" "$NODE" --import ./scripts/host-sdk.ts --test test/*.test.ts
python3 scripts/delivery-ownership-pty.py --node "$NODE" --host "$HOST" --output "$EVIDENCE/deliver"
python3 scripts/delivery-ownership-pty.py --node "$NODE" --host "$HOST" --output "$EVIDENCE/restore" --restore
python3 scripts/delivery-ownership-pty.py --node "$NODE" --host "$HOST" --output "$EVIDENCE/fullscreen" --restore --tui-mode fullscreen
PI_SDK_PACKAGE="$HOST/package.json" "$NODE" --import ./scripts/host-sdk.ts scripts/delivery-role-proof.ts "$EVIDENCE/role"
PI_SDK_PACKAGE="$HOST/package.json" "$NODE" --import ./scripts/host-sdk.ts scripts/delivery-identity-proof.ts "$EVIDENCE/identity"
```

For optional live threshold-compaction verification against configured Bedrock models:

```sh
PI_SDK_PACKAGE="$(npm root -g)/@earendil-works/pi-coding-agent/package.json" \
  node --import ./scripts/host-sdk.ts scripts/compaction-smoke.ts --live \
  --models global.openai.gpt-6.2-sol,global.anthropic.claude-haiku-5-5 \
  --output /tmp/pi-goal-compaction-smoke
```

## Interactive `/goal` smoke and release gate

Changes touching `src/`, `extensions/`, `prompts/`, or Pi resource declarations require interactive TUI `/goal` evidence (not `pi -p` print mode, which can exit before a queued continuation turn completes):

```sh
rm -f /tmp/pi-codex-goal-slash-smoke.txt && rm -rf /tmp/pi-codex-goal-slash-smoke-session
pi --model google/gemini-4-neon --session-dir /tmp/pi-codex-goal-slash-smoke-session
# Submit (in tmux, send CSI-u Enter: $'\033[13u'):
# /goal Create /tmp/pi-codex-goal-slash-smoke.txt containing PI_GOAL_SLASH_OK, verify the file content from the filesystem, inspect the current goal, and mark the goal complete only after verification. Final reply must include the verified file path, verified content, and final goal status.
```

During [automatic npm releases](https://github.com/fitchmultz/.github/blob/main/docs/npm-releases.md), `.github/workflows/npm-release.yml` reuses verified pull-request `qualification-receipt` artifacts via `npm-release-coverage.yml` when the runtime tree and resolved Official/Fitch Pi hosts match, `.github/workflows/release-qualification.yml` verifies candidate/host identities (running offline PTY delivery probes whenever PR coverage is absent or live evidence is required), and `scripts/release-interactive-pty.py` (using `zai/glm-5.3-flash` via `ZAI_API_KEY`) runs whenever runtime-affecting files changed since the previous release.
