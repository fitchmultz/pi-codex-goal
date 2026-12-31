# Quality verification

## Adoption

This package follows the [Agentic Engineering Baseline](https://fitchhub.com/standards/agent-baseline.md), [Strict Oxlint and Oxfmt Engineering Standard](https://fitchhub.com/standards/oxlint-oxfmt.md), and [Python Engineering Standard](https://fitchhub.com/standards/python.md). The [standards record](../.fitchhub/standards-record.json) owns the adopted versions, standing waivers, and size overrides.

## Verification owners

- [package.json](../package.json) defines the script commands and tool requirements, [package-lock.json](../package-lock.json) resolves npm dependencies, and [scripts/check.ts](../scripts/check.ts) groups the checks. [GitHub Actions workflows](../.github/workflows) run the CI lanes. CI receipts capture resolved tool versions, file selection, commands, and results. See [development checks](development.md) for how to run the gates and Pi probes.
- [tsconfig.json](../tsconfig.json) owns the NodeNext compiler project. [`.oxlintrc.json`](../.oxlintrc.json) and [`.oxfmtrc.json`](../.oxfmtrc.json) own Oxlint and Oxfmt rules and scope. [ruff.toml](../ruff.toml) and [ty.toml](../ty.toml) own Python lint, format, and type-check settings.
- [scripts/quality-policy.ts](../scripts/quality-policy.ts) verifies source coverage, effective options, and gate wiring. [scripts/python-policy.ts](../scripts/python-policy.ts) verifies Python source and test coverage. The [Oxlint policy plugin](../scripts/oxlint-suppressions-plugin.mjs) rejects inline disables, compiler escapes missed by native lint, and production imports from tests.
- [tools/check-size.sh](../tools/check-size.sh) checks the baseline file byte and line ceilings. [tools/check-waivers.mjs](../tools/check-waivers.mjs) validates the standards record against its schema, checks scope and expiry, and runs the waiver removal probes in CI.
- [scripts/lint-workflows.ts](../scripts/lint-workflows.ts) runs `actionlint` with ShellCheck for workflows and standalone ShellCheck for tracked shell scripts. Its narrow tool-lag tolerance covers only the `actionlint` diagnostic for the top-level `concurrency.queue: max` entry in [npm-version.yml](../.github/workflows/npm-version.yml).

## Host declaration checks

Pi loads the extension from TypeScript source. The [host project](../tsconfig.json) uses Pi's extension view of `pi-ai` for `StringEnum`. Fitch Pi qualification runs with `--skipLibCheck false`. The default development install and Official Pi lane use `skipLibCheck: true` for two upstream declaration conflicts. Adding DOM globals would misrepresent the Node runtime:

- `@earendil-works/pi-coding-agent/dist/core/tools/find.d.ts` references `path.PlatformPath`, absent from Node 26 types (TS2694).
- [`@google/genai/dist/node/node.d.ts`](https://github.com/googleapis/js-genai/issues/2312) references `RequestInfo` (TS2552) and `HeadersInit` (TS2304).

On SDK review or update, run `npm run typecheck -- --skipLibCheck false` against each host. Remove the setting when the conflicts clear. CI checks all maintained TypeScript and JavaScript, rejects any owned declaration without a separate strict project, and exercises the packed extension on both hosts. The package publishes no declarations.

There are no standing waivers, size overrides, inline suppressions, or bulk suppression baselines.
