# Quality verification record

## Adoption

[Strict Oxlint and Oxfmt v6.0](https://fitchhub.com/standards/oxlint-oxfmt/v6.0.md) applies to this package. [Agent instructions](../AGENTS.md) track the latest edition. [Development checks](development.md) describe the local gate, CI lanes and packed-package probes on official and Fitch Pi.

- The [manifest](../package.json) and [lockfile](../package-lock.json) select npm, Node and the development tools. Node strips types for tests and scripts. Pi loads the shipped TypeScript and Markdown prompt directly; no generated inputs, emitted build, declarations or standalone starter projects. The prompt contract runs in `test/package-manifest.test.ts`.
- [One NodeNext project](../tsconfig.json) checks TypeScript and JavaScript. `skipLibCheck` applies to dependency declarations: the Pi AI provider declarations import JSON without NodeNext import attributes (TS1543). The [policy CLI](../scripts/quality-policy.ts) rejects new maintained declarations until checked with `skipLibCheck: false`.
- [Oxlint](../.oxlintrc.json) treats `src/`, `extensions/` and `scripts/` as production. `test/` includes runner files and test-only support. Only collected suites allow `nodeTest` from `node:test` for module-level registration; awaiting registrations would serialize them. The allowance matches origin and name, not nesting. Await or return every `t.test`. Both `test-d` and `spec-d` use the dedicated compiler-test profile.
- [Oxfmt](../.oxfmtrc.json) owns supported source, Markdown, JSON and YAML. npm owns the lockfile. Python PTY drivers and image assets are outside formatter scope.

## Evidence at [48f759e](https://github.com/fitchmultz/pi-codex-goal/commit/48f759e010a1b3f939222e54f116122b6a36ce30)

- Frozen install: `npm ci --ignore-scripts`, npm 12.2.3 on Node 26.15.1. Oxlint and `@oxlint/plugins` 1.98.0, Oxfmt 0.83.0, tsrs 7.1.0-rc.5 for typed lint, TypeScript 7.1.2 for compilation. `npm audit` reported no vulnerabilities.
- `npm run policy:check` compared Git paths with `oxlint --debug=files .` and `tsc --listFilesOnly` after inspecting effective options. Both covered all 96 sources: 42 runtime, one entry point, 15 scripts (including the checked JS plugin), 31 runtime suites, three quality suites and five test helpers. A disposable copy with an extra blank line in each supported file matched all 113 expected paths via `oxfmt --list-different .`.
- `format:check`, `lint`, `typecheck` and all five `test:quality` cases passed. `oxlint --print-config` matched all 100 Appendix A root rules, with explicit local options for rest arguments and parameter mutation. Temporary CLI probes caught discarded callback results, a Promise imported by JS from a TS script, a redundant production predicate and an unused directive. Removing each temporary negative type-test directive exposed TS2322 at the intended assignment. No bulk baseline or inline disables.

## Quality exception: compaction preparation

**QX-001.** Removing the [file override](../.oxlintrc.json) produces two `no-param-reassign` errors (`props: true`) in [filterGoalCompactionInput](../src/goal-compaction.ts). Pi and custom summarizers consume the same preparation object synchronously and ignore a replacement return value. Mutating the input arrays instead would change borrowed message lists. Replace only `messagesToSummarize` and `turnPrefixMessages` on the original object. [Compaction tests](../test/goal-compaction.test.ts) passed, including history, message and boundary preservation.

Oxlint exempts property writes on parameters named `preparation` only in that file; review new writes there. Other parameters and direct reassignment stay checked. Remove the exception if Pi adopts replacement inputs or the rule can target individual properties.
