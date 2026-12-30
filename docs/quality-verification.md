# Quality verification

## Adoption

This package follows the [Agentic Engineering Baseline](https://fitchhub.com/standards/agent-baseline.md), [Strict Oxlint and Oxfmt Engineering Standard](https://fitchhub.com/standards/oxlint-oxfmt.md), and [Python Engineering Standard](https://fitchhub.com/standards/python.md). The [standards record](../.fitchhub/standards-record.json) owns the adopted versions, standing waivers, and size overrides.

## Verification owners

- [package.json](../package.json) defines the script commands and tool requirements, [package-lock.json](../package-lock.json) resolves npm dependencies, and [scripts/check.ts](../scripts/check.ts) groups the checks. [GitHub Actions workflows](../.github/workflows) run the CI lanes. CI receipts capture resolved tool versions, file selection, commands, and results. See [development checks](development.md) for how to run the gates and Pi probes.
- [tsconfig.json](../tsconfig.json) owns the NodeNext compiler project. [`.oxlintrc.json`](../.oxlintrc.json) and [`.oxfmtrc.json`](../.oxfmtrc.json) own Oxlint and Oxfmt rules and scope. [ruff.toml](../ruff.toml) and [ty.toml](../ty.toml) own Python lint, format, and type-check settings.
- [scripts/quality-policy.ts](../scripts/quality-policy.ts) verifies source coverage, effective options, and gate wiring. [scripts/python-policy.ts](../scripts/python-policy.ts) verifies Python source and test coverage. The [Oxlint policy plugin](../scripts/oxlint-suppressions-plugin.mjs) rejects inline disables, compiler escapes missed by native lint, and production imports from tests.
- [tools/check-size.sh](../tools/check-size.sh) checks the baseline file byte and line ceilings. [tools/check-waivers.mjs](../tools/check-waivers.mjs) validates the standards record against its schema, checks scope and expiry, and runs the waiver removal probes in CI.
- [scripts/lint-workflows.ts](../scripts/lint-workflows.ts) runs `actionlint` with ShellCheck for workflows and standalone ShellCheck for tracked shell scripts. Its narrow tool-lag tolerance covers only the `actionlint` diagnostic for the top-level `concurrency.queue: max` entry in [npm-version.yml](../.github/workflows/npm-version.yml).

## Standing waivers

- `skip-lib-check-transitive-dts`: `tsconfig.json` keeps `skipLibCheck: true` because `tsc --noEmit --skipLibCheck false` fails on transitive declarations in this Node-only project. `@google/genai` references the unavailable DOM types `RequestInfo` and `HeadersInit`, and `@earendil-works/pi-coding-agent` references `path.PlatformPath` under `@types/node` 26. The quality policy enforces zero repository-owned declaration files.
- `first-party-release-workflows-main`: Non-secret check callers in [pi-compatibility.yml](../.github/workflows/pi-compatibility.yml) (`resolve-hosts.yml@main` and `pi-compatibility.yml@main`) are permitted directly by Baseline v1.8 §8. This standing waiver covers the secret-bearing/OIDC `fitchmultz/.github` reusable workflow callers in [npm-version.yml](../.github/workflows/npm-version.yml) and [npm-release.yml](../.github/workflows/npm-release.yml) on `@main` to match the fleet release policy and `release-coverage.mjs`'s `automationRef`. The workflow checker limits `@main` to first-party `fitchmultz/.github/.github/workflows/*.yml` reusable workflows, requires full 40-character commit SHA pins for external GitHub Actions, and requires digest pins for container images.

There are no size overrides (`sizeOverrides: []`), inline lint suppressions, or bulk suppression baselines.
