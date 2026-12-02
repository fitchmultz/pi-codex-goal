# Strict quality verification

Appendix B adoption record for `fitchmultz/pi-codex-goal`.

## Adoption record

- **Repository:** `fitchmultz/pi-codex-goal`
- **Adopted standard:** [Strict Oxlint and Oxfmt Engineering Standard v5.8](https://fitchhub.com/standards/oxlint-oxfmt/v5.8.md)
- **Runtimes and package manager:** Node.js `>=24.22.3 <25 || >=26.13.1` (`.nvmrc` Node 24) and `npm@12.2.0` (`packageManager`)
- **Installed toolchain versions:** `oxlint 1.96.0`, `@oxlint/plugins 1.96.0`, `tsrs 7.1.0-beta.tsrs8`, `oxfmt 0.81.0`, `typescript 7.0.2`
- **Configuration files and compiler project:** `.oxlintrc.json`, `.oxfmtrc.json`, and `tsconfig.json` (covering all maintained `.ts` files; `skipLibCheck: true` applies only to third-party declarations, and adding any `.d.ts` file fails `policy:check` until a dedicated `skipLibCheck: false` declaration project exists)
- **Source profiles:** `src/`, `extensions/`, and `scripts/` are production; `test/` contains tests (`test/*.test.ts`, `test/quality/policy.test.ts`, `test/quality/native.test.ts`) and test-only support (`test/support/**`)
- **Acceptance command:** `npm run check` (`npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run policy:check`, `npm test`, `npm run test:quality`, `npm run pack:check` — run independently, failing if any gate fails); `npm run check:compat` and `prepublishOnly` invoke `npm run check`
- **Formatter and generator ownership:** Oxfmt owns all supported maintained formats (`sortPackageJson: true`, `sortImports: false`); `.gitattributes` enforces LF checkouts; Python PTY probes (`scripts/*.py`) keep Python checks; there are no emitted build outputs or generated implementation files
- **Verification evidence:** Verified on [PR #147](https://github.com/fitchmultz/pi-codex-goal/pull/147) (branch `chore/oxlint-oxfmt-v5-8`, baseline commit `ffc9abb3d02359bcd23bdf6908ab17896ef7a3a3`) locally via `oxlint --print-config`, `oxlint --debug=files .`, `tsrs --noEmit`, `npm run check`, `npm run check:compat`, `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:quality`, and `npm run pack:check`; hosted CI checks `compatibility / compatibility`, `fleet / compatibility`, and `resolve / resolve` all passed on `ffc9abb` (with subsequent policy-gate hardening tracked on PR #147)

## Mappings and policy safeguards

No Section 2 quality exceptions or inline lint-disable directives are active in the repository:

- **`node:test` registration profile (Section 6.4 Option 2):** `test/**/*.test.ts` allowlists `nodeTest` imported from `"node:test"` in `typescript/no-floating-promises`, preserving floating-Promise detection on unawaited nested `t.test(...)` subtests, same-named locals, wrong-origin imports, test-body calls, and unrelated calls (`test/quality/native.test.ts`).
- **Compaction preparation hook mutation (Section 3.2):** `src/goal-compaction.ts` uses a file-scoped `no-param-reassign` override with `props: true` and `ignorePropertyModificationsFor: ["preparation"]` because Pi's `session_before_compact` hook and `pi-codex-goal:compaction-input` event-bus callers observe in-place updates on `preparation.messagesToSummarize` and `preparation.turnPrefixMessages`.
- **Retired v5.2 exceptions (zero active exceptions remain):**
  - `QX-001` (`nodeTest`): folded into the standard's defined Section 6.4 `node:test` profile.
  - `QX-002` (`src/goal-compaction.ts` directives): replaced by the native Section 3.2 `ignorePropertyModificationsFor: ["preparation"]` file-scoped override.
  - `QX-003` (`src/tools.ts` 5-arg Pi tool `execute` callbacks): retired by v5.8 raising production `max-params` to `5`.
  - `QX-004` (`tsrs` in place of `oxlint-tsgolint`): retired by v5.8 adopting `tsrs` as the standard type-aware backend.
- **Repo-owned quality safeguards:** `scripts/quality-policy.ts` enforces minimum lint/compiler floors (without acting as a ceiling against stricter rules), ensures `./scripts/oxlint-suppressions-plugin.mjs` (`repo-policy/no-disables` and `repo-policy/no-test-imports`) and `typescript/no-require-imports` remain enabled, verifies source coverage across `git ls-files`, `oxlint --debug=files .`, `tsc --listFilesOnly`, and Git ignores, and ensures required `package.json` gates stay wired (`test/quality/policy.test.ts`). The native v5.8 Oxlint JS plugin `scripts/oxlint-suppressions-plugin.mjs` (`repo-policy/no-disables`, using `context.sourceCode.getDisableDirectives()` and `context.sourceCode.getAllComments()`) rejects all inline `oxlint-*` and `eslint-*` directives, throws on directive parser problems or blanket/self-targeted directives so a directive cannot silence the rule itself, and rejects `@ts-ignore`, `@ts-nocheck`, and `@ts-expect-error` suppression comments (while allowing `@ts-check`) in checked `.js`/`.jsx`/`.mjs`/`.cjs` files, while native `typescript/ban-ts-comment` enforces `@ts-*` directive rules on `.ts`/`.tsx`/`.mts`/`.cts` files. The same Oxlint JS plugin's `repo-policy/no-test-imports` rule (resolving relative specifiers against the importing file's repo-relative path) together with root `typescript/no-require-imports` enforces production-to-test import boundaries (`test/type-hygiene.test.ts`). `test/quality/native.test.ts` verifies the repository's `node:test` `allowForKnownSafeCalls` override boundary, the `repo-policy/no-disables` JS plugin (including checked-JS `@ts-*` enforcement), and `typescript/ban-ts-comment`.
