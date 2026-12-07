# Quality Verification Record

## Adoption record

- **Repository & standard:** `fitchmultz/pi-codex-goal` — [Strict Oxlint and Oxfmt Engineering Standard v5.8](https://fitchhub.com/standards/oxlint-oxfmt/v5.8.md).
- **Runtime & toolchain:** Node `>=24.22.3 <25 || >=26.13.1`, `npm@12.2.0`; `oxlint 1.96.0`, `@oxlint/plugins 1.96.0`, `tsrs 7.1.0-beta.tsrs8`, `oxfmt 0.81.0`, `typescript 7.0.2` ([`package.json`](../package.json)).
- **Configs, profiles & gates:** [`.oxlintrc.json`](../.oxlintrc.json) (`scripts/oxlint-suppressions-plugin.mjs`, §6.4 `nodeTest` override, and §3.2 `preparation` override on `src/goal-compaction.ts`), [`.oxfmtrc.json`](../.oxfmtrc.json), and [`tsconfig.json`](../tsconfig.json). Production profile: `src/`, `extensions/`, `scripts/`; test profile: `test/*.test.ts`, `test/quality/*.test.ts`, and `test/support/**` (no handwritten `.d.ts`). Acceptance: `npm run check` (`npm run check:compat`).
- **Ownership & verification:** `oxfmt` owns all supported tracked files (`npm` owns `package-lock.json`, Python PTY probes `scripts/*.py` keep Python checks, and there are no emitted build or generated files). Verified in [#147](https://github.com/fitchmultz/pi-codex-goal/pull/147) (`ffc9abb`) via `oxlint --print-config`, `oxlint --debug=files .`, `tsrs --noEmit`, `npm run check`, `npm run check:compat`, and passing hosted CI (`compatibility / compatibility`, `fleet / compatibility`, `resolve / resolve`).

## Quality-exception record

None. Zero Section 2 `QX-*` exceptions or inline disable directives are active.
