# Quality Verification Record

- **Standard:** `fitchmultz/pi-codex-goal` adopts [Oxlint/Oxfmt v5.8](https://fitchhub.com/standards/oxlint-oxfmt/v5.8.md).
- **Toolchain & scope:** Runtime, `npm`, `oxlint`, `tsrs`, `oxfmt`, and `typescript` in [`package.json`](../package.json); [`.oxlintrc.json`](../.oxlintrc.json), [`.oxfmtrc.json`](../.oxfmtrc.json), and [`tsconfig.json`](../tsconfig.json) cover `src/`, `extensions/`, `scripts/`, and `test/`.
- **Ownership & gate:** `oxfmt` formats tracked files (`npm` owns `package-lock.json`, no build outputs); acceptance is `npm run check`.
- **Evidence & exceptions:** Verified in [#147](https://github.com/fitchmultz/pi-codex-goal/pull/147) (`ffc9abb`). Active `QX-*`: none.
