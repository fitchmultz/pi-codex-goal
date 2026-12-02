# Strict quality verification

Appendix B adoption record for `fitchmultz/pi-codex-goal`.

## Adoption record

- **Repository:** `fitchmultz/pi-codex-goal`
- **Adopted standard:** [Strict Oxlint and Oxfmt Engineering Standard v5.8](https://fitchhub.com/standards/oxlint-oxfmt/v5.8.md)
- **Runtimes and package manager:** Node.js `>=24.22.3 <25 || >=26.13.1` (`.nvmrc` Node 24) and `npm@12.2.0` (`packageManager`)
- **Installed toolchain versions:** `oxlint 1.96.0`, `tsrs 7.1.0-beta.tsrs8`, `oxfmt 0.81.0`, `typescript 7.0.2`, `oxc-parser 0.157.0`
- **Configuration files and compiler project:** `.oxlintrc.json`, `.oxfmtrc.json`, and `tsconfig.json` (covering all maintained `.ts` files; `skipLibCheck: true` applies only to third-party declarations, and adding any `.d.ts` file fails `policy:check` until a dedicated `skipLibCheck: false` declaration project exists)
- **Source profiles:** `src/`, `extensions/`, and `scripts/` are production; `test/` contains tests (`test/*.test.ts`, `test/quality/policy.test.ts`) and test-only support (`test/support/**`)
- **Acceptance command:** `npm run check` (`npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run policy:check`, `npm test`, `npm run test:quality`, `npm run pack:check` — run independently, failing if any gate fails); `npm run check:compat` and `prepublishOnly` invoke `npm run check`
- **Formatter and generator ownership:** Oxfmt owns all supported maintained formats (`sortPackageJson: true`, `sortImports: false`); `.gitattributes` enforces LF checkouts; Python PTY probes (`scripts/*.py`) keep Python checks; there are no emitted build outputs or generated implementation files
- **Verification evidence:** Verified on branch `chore/oxlint-oxfmt-v5-8` (PR linked at adoption) via `oxlint --print-config`, `oxlint --debug=files .`, `npm run check`, `npm run check:compat`, `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test`, and `npm run pack:check`, plus hosted `Pi compatibility` CI

## Mappings, preserved conventions, and safeguards

- **Preserved stricter threshold (Section 9.5):** Production `max-params` stays at `4` (stricter than the v5.8 baseline of `5`) because all production functions except Pi's 5-parameter `registerTool` `execute` callbacks (`QX-003`) already pass cleanly with `max-params: 4`.
- **`node:test` registration profile (Section 6.4 Option 2):** `test/**/*.test.ts` allowlists `nodeTest` imported from `"node:test"` in `typescript/no-floating-promises`, preserving floating-Promise detection on unawaited nested `t.test(...)` subtests, same-named locals, and unrelated calls (`QX-001` retired into the defined profile).
- **Compaction preparation hook mutation (Section 3.2):** `src/goal-compaction.ts` uses a file-scoped `no-param-reassign` override with `props: true` and `ignorePropertyModificationsFor: ["preparation"]` because Pi's `session_before_compact` hook and `pi-codex-goal:compaction-input` event-bus callers observe in-place updates on `preparation.messagesToSummarize` and `preparation.turnPrefixMessages` (`QX-002` retired into the native Section 3.2 mapping).
- **Retired `QX-004` (`tsrs` backend):** `tsrs` is now the standard v5.8 type-aware backend; `oxlint-tsgolint` is unused.
- **Repo-owned quality safeguards:** `scripts/quality-policy.ts` enforces minimum lint/compiler floors (preserving stricter local rules such as `max-params: 4`), verifies source coverage across `git ls-files`, `oxlint --debug=files .`, `tsc --listFilesOnly`, and Git ignores, and ensures required `package.json` gates stay wired (`test/quality/policy.test.ts`). `scripts/quality-source.ts` binds `QX-003` to `create_goal` / `update_goal` in `src/tools.ts`, rejects other inline disables and `@ts-*` escapes, and enforces production-to-test import boundaries (`test/type-hygiene.test.ts`).

## Quality-exception record

### QX-003: Pi supplies tool context fifth

- **ID and title:** `QX-003` — Pi supplies tool context as argument 5 on `registerTool` `execute` callbacks.
- **Rule, option, or threshold; installed tool versions:** `max-params` (`4`, preserved under Section 9.5); `oxlint 1.96.0`, `tsrs 7.1.0-beta.tsrs8`, `typescript 7.0.2`.
- **Scope:** `create_goal` and `update_goal` `execute` methods passed to `pi.registerTool` inside `registerGoalTools` in `src/tools.ts`.
- **Diagnostic and required contract:** `max-params` flags 5 parameters (`_toolCallId, params, _signal, _onUpdate, ctx`) against the preserved production cap of `4`. Pi's `ToolDefinition.execute` contract (`@earendil-works/pi-coding-agent` `dist/core/extensions/types.d.ts`) passes `ctx` (`ExtensionContext`) as argument five.
- **Best reasonable compliant alternative and demonstrated quality cost:** Changing the callback to 4 parameters (`execute(toolCallId, params, signal, ctx)`) fails canonical `tsc 7.0.2` with `TS2345` because parameter 4 is `AgentToolUpdateCallback | undefined`, not `ExtensionContext`; wrapping with rest parameters or forwarding adapters would hide the 5-argument SDK signature without improving safety.
- **Eligibility ground:** Supported-contract harm (`ExtensionContext` is required for goal persistence and tool accounting).
- **Chosen adjustment and why its scope is appropriate:** Two next-line directives (`// oxlint-disable-next-line max-params -- QX-003: Pi passes the tool context as argument five.`) on `create_goal` and `update_goal` `execute` in `src/tools.ts`, enforced by `scripts/quality-source.ts` (`toolSites` asserts exact function, tool names, and `params.length === 5`).
- **Verification commands, relevant tests, and results:** `npm run lint`, `npm run typecheck`, `npm run policy:check`, `npm test` (including `test/type-hygiene.test.ts` and `test/commands.test.ts`).
- **Retained protection, lost detection, and established assumptions:** All other production functions remain capped at 4 parameters, adding a 6th parameter to either tool fails `scripts/quality-source.ts`, and all type/async/mutation checks stay active.
- **Review and revisit trigger:** When Pi changes `ToolDefinition.execute` or `max-params` supports callback-origin exemptions natively.
