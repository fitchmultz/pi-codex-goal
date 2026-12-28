# Quality verification record

## Adoption

This package adopts [Agentic Engineering Baseline v1.5](https://fitchhub.com/standards/agent-baseline/v1.5.md), [Strict Oxlint and Oxfmt Engineering Standard v6.2](https://fitchhub.com/standards/oxlint-oxfmt/v6.2.md), and [Python Engineering Standard v1.4](https://fitchhub.com/standards/python/v1.4.md). [Agent instructions](../AGENTS.md) track the latest canonical URLs. [Development checks](development.md) describe the local gate, CI lanes, and packed-package probes on official Pi and Fitch Pi.

- **TypeScript and JavaScript runtime:** The [manifest](../package.json) and [lockfile](../package-lock.json) select npm, Node, and the development tools (`oxlint` and `@oxlint/plugins` 1.99.0, `oxfmt` 0.84.0, `tsrs` 7.1.0, `typescript` 7.1.2). Node strips types for tests and scripts. Pi loads the shipped TypeScript and Markdown prompt directly; there are no generated inputs, emitted builds, handwritten declarations, or standalone starter projects. The prompt contract runs in `test/package-manifest.test.ts`.
- **Compiler:** [One NodeNext project](../tsconfig.json) checks all maintained TypeScript and JavaScript. `skipLibCheck` applies to dependency declarations: the Pi AI provider declarations import JSON without NodeNext import attributes (TS1543). The [policy CLI](../scripts/quality-policy.ts) rejects new maintained declarations until checked with `skipLibCheck: false`.
- **Oxlint:** [`.oxlintrc.json`](../.oxlintrc.json) matches the Appendix A v6.2 base rules (`no-param-reassign: { props: false }`, `import/no-cycle: { ignoreTypes: true }`, `unicorn/require-post-message-target-origin: "off"`, production structural limits `15/4/7/1000`), plus the local `repo-policy` plugin (`no-disables`, `no-test-imports`) and `typescript/no-require-imports`. `src/`, `extensions/`, and `scripts/` use the production profile; `test/` and `test-d`/`spec-d` use `20/5/8` limits with `no-empty-function: "off"`. Only collected suites allow `nodeTest` from `node:test` for module-level registration; awaiting registrations would serialize them. Await or return every nested `t.test`.
- **Oxfmt:** [`.oxfmtrc.json`](../.oxfmtrc.json) owns supported JS/TS, Markdown, JSON, TOML, and YAML. npm owns `package-lock.json`. Ruff owns Python formatting. Image assets are outside formatter scope.
- **Python:** The stdlib-only Python scripts and unit tests follow the lean standalone-script profile with [`.python-version`](../.python-version) (`3.15.3`), [`ruff.toml`](../ruff.toml) (v1.4 Appendix A selection minus `PT` for unittest-only, `S606` retained in `ignore`, `per-file-ignores` for `test/** = ["S101", "ANN"]` and `scripts/** = ["T20"]`), and [`ty.toml`](../ty.toml) (`respect-type-ignore-comments = false` and all six v1.4 error rules).
- **CI and GitHub Actions workflows:** First-party reusable workflows in `fitchmultz/.github/.github/workflows/*.yml@main` stay at `@main` (each workflow checks out its resolved `job.workflow_sha`; internal `fitchmultz/*` repositories are never pinned to raw commit SHAs). Third-party actions are pinned to full commit SHAs, and [`.github/workflows/pi-compatibility.yml`](../.github/workflows/pi-compatibility.yml) sets up Python from `.python-version` (`actions/setup-python`) and installs pinned `shellcheck` (0.12.0), `actionlint` (1.7.12), `ruff` (0.17.8), and `ty` (1.5.0) archives with verified SHA-256 checksums in its `python-workflows` job. Workflow validation ([`scripts/lint-workflows.ts`](../scripts/lint-workflows.ts)) runs `actionlint -shellcheck shellcheck -format '{{json .}}'` across all `.github/workflows/*.{yml,yaml}` files without `-ignore`, tolerating only the exact `syntax-check` diagnostic on the verified top-level `concurrency.queue: max` line of `.github/workflows/npm-version.yml`.

## Reproducible verification

Run these commands from the repository root to regenerate full coverage and acceptance evidence for any revision:

- `npm ci --ignore-scripts` — frozen install matching `package-lock.json` and `packageManager`.
- `npm run check:static` — runs `format:check`, type-aware `lint`, `policy:check` (comparing Git inventory against `oxlint --debug=files .` and `tsc --listFilesOnly`, verifying effective options and gate wiring), `test:quality` (`test/quality/*.test.ts`), and `pack:check`.
- `npm run check:runtime` — runs `typecheck` (`tsc`) and `test` (`test/*.test.ts`).
- `npm run check:python` — runs `policy:python` (comparing Git `.py`/`.pyi` inventory against `ruff check --show-files .` and `unittest` discovery), `lint:python` (`ruff check .`), `format:python:check` (`ruff format --check .`), `typecheck:python` (a single `ty check -vv --error-on-warning --output-format concise` invocation that checks Git `.py`/`.pyi` coverage and prints concise diagnostics without debug logs on failure), and `test:python` (`python3 -m unittest discover -s test -p 'test_*.py'`).
- `npm run check:workflows` — runs `lint:workflows` (`node scripts/lint-workflows.ts`).
- `npm run check` — runs all static, runtime, Python, and workflow gates together.

## Quality exceptions

None active.

- **Retired `QX-001` (compaction preparation):** Previously exempted property writes on `preparation` in [filterGoalCompactionInput](../src/goal-compaction.ts) under Oxlint/Oxfmt v6.0 (`no-param-reassign: { props: true }`). Retired on adoption of Oxlint/Oxfmt v6.2, which sets `no-param-reassign: { props: false }` in the base profile while keeping parameter rebinding prohibited.
