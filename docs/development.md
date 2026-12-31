# Development and release checks

[Back to the README](../README.md)

## Local setup and policy gates

Node.js 26.13.1+ (`>=26.13.1`) is tested and supported. The package's `engines.node` range (`>=24 <25 || >=26.13.1`) does not block installing on Node.js 24.x, which has no support guarantee and no Node 24 CI testing.

Use the `npm` version in `packageManager` and the `python3` version in [`.python-version`](../.python-version). The full gate uses `sh`, `node`, `shellcheck`, `actionlint`, `ruff`, and `ty`.

```sh
npm ci
npm run check
```

The project `.npmrc` disables lifecycle scripts, including `prepublishOnly` during `npm publish`. Run the checks explicitly as shown above. Publish releases through the qualified OIDC workflow.

`npm run check` (also `check:compat` and `prepublishOnly`) runs independent checks and fails if any fail. [package.json](../package.json) defines the commands, and [scripts/check.ts](../scripts/check.ts) groups them. CI splits them across three jobs:

- `npm run check:static` runs `format:check`, type-aware `lint`, `policy:check`, `check:size`, `check:waivers`, `test:quality`, and `pack:check` (`npm pack --dry-run --ignore-scripts`) once in the shared fleet `static` job.
- `npm run check:runtime` runs `typecheck` and `test` (`test/*.test.ts`) for each Pi host.
- `npm run check:python` and `npm run check:workflows` share the `python-workflows` job in [pi-compatibility.yml](../.github/workflows/pi-compatibility.yml), using checksum-verified tool binaries. Connected CI also runs `npm audit --package-lock-only`.
  - `check:python` verifies Ruff, `ty`, and `unittest` coverage, lints and checks formatting with Ruff, checks types with `ty`, and runs `test:python` (`python3 -W error -m unittest discover -s test -p 'test_*.py'`).
  - `check:workflows` runs `lint:workflows` to lint workflows with `actionlint` and ShellCheck, enforce full commit SHA and container digest pins, and run standalone `shellcheck` on shell scripts. Update all `fitchmultz/.github` workflow pins together so PR qualification, versioning, and publication use one reviewed commit.

See [quality verification](quality-verification.md) for ownership and verification context, and the [standards record](../.fitchhub/standards-record.json) for pinned standards, waivers, and size overrides.

Run tests with an empty HOME/agent profile and a short `TMPDIR` outside your home tree. Keep host-supplied runtime packages in both optional `*` `peerDependencies` and pinned `devDependencies`. When testing local checkout installs, install in only one Pi config scope at a time (see [AGENTS.md](../AGENTS.md)).

## Running tests in parallel

`npm test` and `npm run test:quality` run files in separate processes and randomize test order. To replay a failure, use the seed printed by Node with the same file selection, for example `node --test --test-random-seed=12345 test/*.test.ts`.

CI runs the complete runtime suite on each Pi host. To divide one host's suite between workers, run one [Node shard](https://nodejs.org/api/cli.html#--test-shard) per worker against the same checkout:

```sh
node --test --test-shard=1/2 test/*.test.ts
node --test --test-shard=2/2 test/*.test.ts
```

## Native delivery, compaction, and PTY probes

`test/native-*.test.ts` exercises delivery, compaction, recovery, and goal lifecycle behavior in real Pi sessions. `test/provider-context.test.ts`, `test/goal-compaction.test.ts`, and `test/goal-runtime-status.test.ts` cover provider prefix stability, one-shot objective refresh, and single-row terminal-safe rendering.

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

For a manual `/goal` smoke test, use the interactive TUI. `pi -p` print mode can exit before a queued continuation turn completes. This manual check is separate from release qualification.

```sh
rm -f /tmp/pi-codex-goal-slash-smoke.txt && rm -rf /tmp/pi-codex-goal-slash-smoke-session
pi --model google/gemini-4-neon --session-dir /tmp/pi-codex-goal-slash-smoke-session
# Submit (in tmux, send CSI-u Enter: $'\033[13u'):
# /goal Create /tmp/pi-codex-goal-slash-smoke.txt containing PI_GOAL_SLASH_OK, verify the file content from the filesystem, inspect the current goal, and mark the goal complete only after verification. Final reply must include the verified file path, verified content, and final goal status.
```

[Automatic npm releases](https://github.com/fitchmultz/.github/blob/main/docs/npm-releases.md) require no live model or provider credentials. `release-qualification.yml` always verifies the candidate tarball, source and both host identities against the release plan and preparation receipt.

On both Official Pi and Fitch Pi, `identity` and `role` exercise real SDK sessions. `deliver`, `restore` and `fullscreen` drive the real Pi CLI in a PTY with a deterministic offline provider. The PR workflow runs all five proofs on the packed extension before issuing a `qualification-receipt`.

When `npm-release-coverage.yml` verifies that receipt for the same tree and resolved hosts, `release-offline-candidate.ts` skips only the repeated delivery proofs. Otherwise it runs all five proofs on both hosts against the retained candidate. `release-verify-evidence.ts` checks that the report matches the candidate, both hosts and the workflow's coverage decision, including the ten proof reports when run at release time.
