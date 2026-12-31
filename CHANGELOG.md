# Changelog

## Unreleased

## 0.7.30 - 2026-12-31

<!-- npm-release:unreleased:start -->

- `/goal` reports oversized objectives before asking you to replace your current goal.
- Clearing a goal, switching branches, or closing a session cancels pending confirmations. A late answer can no longer bring back a cleared goal.

<!-- npm-release:unreleased:end -->

- Allow all Node 24 installs without support guarantee (#186) ([51022d1](https://github.com/fitchmultz/pi-codex-goal/commit/51022d11481f24f2a10ce2da92b2c65ffa28b045))

### What's Changed

- Allow all Node 24 installs without support guarantee by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/186
- chore: adopt FitchHub standards v1.8 / v6.4 / v1.6 by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/187
- Close standards v1.8 audit gaps by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/188
- Exit cleanly when the quality tool installer is interrupted by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/190
- Restore the goal and completion audit after any committed compaction by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/191
- Keep cleared goals cleared and qualify releases on one reviewed revision by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/192

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.29...v0.7.30

## 0.7.29 - 2026-12-28

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Remove the Z.ai live-model gate from goal release qualification (#178) ([450e566](https://github.com/fitchmultz/pi-codex-goal/commit/450e5669709d8f43d979783ac5b0b9752d9abc3e))

### What's Changed

- Remove the Z.ai live-model gate from goal release qualification by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/178
- ci: batch npm version checks weekly (PIF-450) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/179
- fix(goal): guarantee footer teardown in finally on persistence failure and align baseline (PIF-453) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/180
- fix: sanitize terminal controls in UI/dialogs, harden timers/recovery/PTY cleanup, add ESNext.Disposable (PIF-455) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/181
- perf: stream PTY probe trace and remove fixed waits by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/182
- chore: migrate to FitchHub standards v1.5 / v6.2 by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/183
- chore(ci): move Node 24 workflows to Node 26 and document best-effort Node 24 by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/185

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.28...v0.7.29

## 0.7.28 - 2026-12-25

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- chore(deps): bump minimatch override to 11.0.23 (PIF-447) (#177) ([596716d](https://github.com/fitchmultz/pi-codex-goal/commit/596716d2cb453dd0caef4637071c165472546337))

### What's Changed

- chore(deps): bump minimatch override to 11.0.23 (PIF-447) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/177

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.27...v0.7.28

## 0.7.27 - 2026-12-25

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Test against Pi 1.11.0 (PIF-421) (#173) ([b912a95](https://github.com/fitchmultz/pi-codex-goal/commit/b912a954d0a3ab8b77f75cba7e7f8619bb41934a))

### What's Changed

- Test against Pi 1.11.0 (PIF-421) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/173
- fix: use amazon-bedrock provider ID and refresh smoke docs by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/174
- chore: bump Pi development dependencies to 1.12.0 (PIF-447) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/175
- chore(deps): drop obsolete semver override (PIF-447) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/176

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.26...v0.7.27

## 0.7.26 - 2026-12-21

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- fix: avoid double persistent error handling on overflow error turns (#172) ([41e0af5](https://github.com/fitchmultz/pi-codex-goal/commit/41e0af5845500925e7f4fdf3ceb9efa136bde298))

### What's Changed

- fix: avoid double persistent error handling on overflow error turns by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/172

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.25...v0.7.26

## 0.7.25 - 2026-12-17

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Use native Node entry checks and refresh workflow action pins (#170) ([58b50a9](https://github.com/fitchmultz/pi-codex-goal/commit/58b50a99796eec7e6697bdd0fccee66a9cf45db4))

### What's Changed

- Use native Node entry checks and refresh workflow action pins by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/170
- Adopt strict Oxlint and Oxfmt v6 and refresh package checks by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/171

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.24...v0.7.25

## 0.7.24 - 2026-12-16

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Test goal delivery across both native queue behaviors (#168) ([c92abac](https://github.com/fitchmultz/pi-codex-goal/commit/c92abac495c7dac60f74f53714668508babcf9c9))

### What's Changed

- Test goal delivery across both native queue behaviors by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/168
- refactor: retire pre-0.7.23 shims, split static/runtime lanes with coverage reuse, and split lifecycle tests by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/169

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.23...v0.7.24

## 0.7.23 - 2026-12-15

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- docs: explain goal controls and map session state for agents (#167) ([21546c1](https://github.com/fitchmultz/pi-codex-goal/commit/21546c18b5add6fd1d179f7180d2044177bca0c3))

### What's Changed

- docs: polish goal README for clarity and add state-machine map in AGENTS.md by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/167

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.22...v0.7.23

## 0.7.22 - 2026-12-12

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- chore: upgrade Pi devDependencies to 1.10.0 (PEA-246) (#165) ([1895531](https://github.com/fitchmultz/pi-codex-goal/commit/189553162138e76ee3b8bbdb1637831230d6e072))

### What's Changed

- Test against Pi 1.10.0 (PEA-246) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/165
- Resume goals paused by a shared ChatGPT usage limit by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/166

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.21...v0.7.22

## 0.7.21 - 2026-12-11

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- chore: upgrade dev dependencies to latest and remove unused type alias (#164) ([6b8ef3b](https://github.com/fitchmultz/pi-codex-goal/commit/6b8ef3be5aecc8ef6e3639317baa579394c8768b))

### What's Changed

- chore: upgrade dev dependencies and remove unused type alias by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/164

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.20...v0.7.21

## 0.7.20 - 2026-12-11

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- chore: upgrade Pi devDependencies to 1.9.1 (#162) ([065655f](https://github.com/fitchmultz/pi-codex-goal/commit/065655f4f9c09c9aea9cfcecc10f9a807228d158))

### What's Changed

- chore: upgrade Pi devDependencies to 1.9.1 by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/162
- fix: saturate usage counters at MAX_SAFE_INTEGER and single-pass precompiled branch replay by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/163

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.19...v0.7.20

## 0.7.19 - 2026-12-10

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Validate saved goals with a single journal schema (#161) ([591b964](https://github.com/fitchmultz/pi-codex-goal/commit/591b96434307d64e022956a8747eed003e091d8c))

### What's Changed

- Validate saved goals with a single journal schema by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/161

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.18...v0.7.19

## 0.7.18 - 2026-12-10

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Resolve npm CLI for direct package tests (#158) ([d8b3786](https://github.com/fitchmultz/pi-codex-goal/commit/d8b378610941639c19c19cf0ceae76a4f9ac5392))

### What's Changed

- Resolve npm CLI for direct package tests by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/158
- Drop custom Windows npm-cli.js search in package-loading test by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/159
- Reject invalid goal usage during journal restoration by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/160

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.17...v0.7.18

## 0.7.17 - 2026-12-10

<!-- npm-release:unreleased:start -->

- npm no longer blocks installation on unlisted operating systems.

<!-- npm-release:unreleased:end -->

- Let npm install without an OS allowlist (#157) ([cc72708](https://github.com/fitchmultz/pi-codex-goal/commit/cc7270857e3e8dae70d55fb8b11bafcb765cb809))

### What's Changed

- Let npm install without an OS allowlist by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/157

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.16...v0.7.17

## 0.7.16 - 2026-12-10

<!-- npm-release:unreleased:start -->

- Install on Windows without npm rejecting the platform. Windows support is best-effort (#155).

<!-- npm-release:unreleased:end -->

- Allow installation on Windows (#156) ([a0a1f5f](https://github.com/fitchmultz/pi-codex-goal/commit/a0a1f5f0bb21446066fabab3d3226e6d5bb9ea4c))

### What's Changed

- Allow installation on Windows by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/156

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.15...v0.7.16

## 0.7.15 - 2026-12-09

<!-- npm-release:unreleased:start -->

- All goal tools reject unknown argument names so misspellings cannot silently change a request (PEA-243).

<!-- npm-release:unreleased:end -->

- Reject unknown fields on all goal tools (PEA-243) (#154) ([38b6e6a](https://github.com/fitchmultz/pi-codex-goal/commit/38b6e6abe39bd3933c2a73b83cd24525e8b6c3b1))

### What's Changed

- Reject unknown fields on all goal tools (PEA-243) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/154

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.14...v0.7.15

## 0.7.14 - 2026-12-07

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- chore(deps): override transitive minimatch to 11.0.10 (#153) ([893b141](https://github.com/fitchmultz/pi-codex-goal/commit/893b141a926d4af79e06e48b6ebec18c06ea7dd7))

### What's Changed

- chore(deps): override transitive minimatch to 11.0.10 by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/153

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.13...v0.7.14

## 0.7.13 - 2026-12-07

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- chore(quality): replace custom oxc-parser boundary check with native Oxlint rules (#148) ([5ac8815](https://github.com/fitchmultz/pi-codex-goal/commit/5ac8815dfc315c97747d606b320a62f4d1ab509a))

### What's Changed

- chore(quality): replace custom oxc-parser boundary check with native Oxlint rules by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/148
- fix(quality): resolve repo-policy/no-test-imports paths from repo root by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/149
- chore: bump Pi floor to 1.8.0 (PEA-241) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/150
- ci: standardize fleet automation refs and Node tooling by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/151
- chore(docs): audit, enforce, and ablate unstructured agent docs by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/152

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.12...v0.7.13

## 0.7.12 - 2026-12-02

<!-- npm-release:unreleased:start -->

- Require Pi 1.7.0 or later (PEA-240).

<!-- npm-release:unreleased:end -->

- chore: enforce 2-day npm min-release-age cooldown (#143) ([00adb14](https://github.com/fitchmultz/pi-codex-goal/commit/00adb14a39009356300024cae94813f3a6009b8d))

### What's Changed

- chore: enforce 2-day npm min-release-age cooldown by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/143
- chore: raise Pi floor to 1.6.1 (PEA-238) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/144
- chore: raise Pi floor to 1.7.0 (PEA-240) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/145
- chore(quality): adopt Strict Oxlint and Oxfmt Engineering Standard v5.8 by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/147

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.11...v0.7.12

## 0.7.11 - 2026-11-21

<!-- npm-release:unreleased:start -->

- Reject unknown `create_goal` arguments (such as misspelled `token_budget` fields) in schema validation instead of silently creating an unlimited goal.

<!-- npm-release:unreleased:end -->

- ci: release through direct signed version commits (PEA-211) (#136) ([974e34c](https://github.com/fitchmultz/pi-codex-goal/commit/974e34c80e6fc2abcd6f0e8d12a0b1b1827be0f8))

### What's Changed

- ci: release through direct signed version commits (PEA-211) (1/1) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/136
- chore(quality): adopt tsrs@7.1.0-beta.tsrs2 and bump oxlint/oxfmt by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/137
- chore: bump Pi floor to 1.6.0 (PEA-222) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/138
- ci: refresh the shared automation pin to cad44b2 (PEA-225) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/139
- ci: refresh the shared automation pin to 1f78bd6 (PEA-225) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/140
- ci: pin shared automation to 788061a and pass RELEASE_APP_PRIVATE_KEY by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/141
- fix: reject unknown fields on create_goal schema by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/142

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.10...v0.7.11

## 0.7.10 - 2026-11-14

<!-- npm-release:unreleased:start -->

- Require Pi 1.5.2 or later, use Pi's clipboard helper for `/goal copy`, and align transient provider-error recovery with Pi 1.5.2.

<!-- npm-release:unreleased:end -->

- docs: remove obsolete Windows qualification waiver (#133) ([34e083f](https://github.com/fitchmultz/pi-codex-goal/commit/34e083f2d1c32dd3a76fb9f7c8ae0ea7af4fb7a5))

### What's Changed

- docs: remove obsolete Windows qualification waiver by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/133
- Raise the Pi floor to 1.5.2 and use native Pi clipboard and retry helpers by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/134

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.9...v0.7.10

## 0.7.9 - 2026-11-12

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Wake the version workflow only for release events and drop the duplicate main CI run (#129) ([6e8dc6e](https://github.com/fitchmultz/pi-codex-goal/commit/6e8dc6ec240f2b62834863a2c3c8f56d5cedbeb3))

### What's Changed

- Wake the version workflow only for release events and drop the duplicate main CI run by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/129
- ci: align shared automation pins and wire release supersession inputs by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/130
- fix: require patched Node security releases by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/131

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.8...v0.7.9

## 0.7.8 - 2026-11-05

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Adopt strict Oxlint/Oxfmt engineering standard (#127) ([ceee827](https://github.com/fitchmultz/pi-codex-goal/commit/ceee827d42ff4724ec41c8783c29dd4e08ec74c0))

### What's Changed

- Adopt strict Oxlint/Oxfmt engineering standard by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/127

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.7...v0.7.8

## 0.7.7 - 2026-11-03

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Skip no-op releases and restate malformed remediation dispositions (#125) ([2a285fc](https://github.com/fitchmultz/pi-codex-goal/commit/2a285fc0046ff6934582f53e25f8fed2186335f7))

### What's Changed

- Skip no-op releases and restate malformed remediation dispositions by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/125

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.6...v0.7.7

## 0.7.6 - 2026-11-03

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Metadata-only release: no shipped-code changes since 0.7.5. The version bump source ([1b89cb0](https://github.com/fitchmultz/pi-codex-goal/commit/1b89cb00881ec3a26d2342cf05c18a4e9d877a47), merge of #122) is already included in the 0.7.5 release, so 0.7.6 changes only package.json, package-lock.json, and this changelog.

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.5...v0.7.6

## 0.7.5 - 2026-11-03

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Merge pull request #121 from fitchmultz/npm-version-queue-1 ([77bc43d](https://github.com/fitchmultz/pi-codex-goal/commit/77bc43d1d0185b774ef5671972b223d4b8a5ac62))

### What's Changed

- Coalesce queued npm version runs by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/121
- Restore queue: max and the final newline in npm-version.yml by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/122

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.4...v0.7.5

## 0.7.4 - 2026-11-02

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Recheck unreported Cursor reviews in automatic releases (#119) ([b883a00](https://github.com/fitchmultz/pi-codex-goal/commit/b883a001e0a07af0e76a6cc56f0c280e1aa2eab8))

### What's Changed

- Recheck unreported Cursor reviews in automatic releases by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/119

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.3...v0.7.4

## 0.7.3 - 2026-11-02

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Raise the Pi floor to 1.5.0 (#117) ([423753a](https://github.com/fitchmultz/pi-codex-goal/commit/423753a660590611842c4fbd98f567e47d2d1b3a))

### What's Changed

- Raise the Pi floor to 1.5.0 by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/117

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.2...v0.7.3

## 0.7.2 - 2026-11-01

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Skip inference for Goal release-harness changes (#115) ([45099c0](https://github.com/fitchmultz/pi-codex-goal/commit/45099c01307e33d8453dce7b7f892d903189fff1))

### What's Changed

- Skip inference for Goal release-harness changes by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/115

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.1...v0.7.2

## 0.7.1 - 2026-11-01

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- Automate qualified Goal npm releases (3/3) (#113) ([73440d2](https://github.com/fitchmultz/pi-codex-goal/commit/73440d28a039eb42bb8941aa18fb91f0d7c4c24f))

### What's Changed

- Automate native Goal release qualification (1/3) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/111
- Use Z.ai for interactive Goal qualification (2/3) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/112
- Automate qualified Goal npm releases (3/3) by @fitchmultz in https://github.com/fitchmultz/pi-codex-goal/pull/113

**Full Changelog**: https://github.com/fitchmultz/pi-codex-goal/compare/v0.7.0...v0.7.1

## 0.7.0

- Show the current goal's status and objective below the editor; `/goal` still shows the full details.
- Add model-declared `waiting` goals for named background work that delivers its own result, stopping hidden continuation loops and active time while waiting (#105). Reactivate on new user/steering/extension input or explicit `/goal resume`, preserve waiting reasons across sessions, and keep goal bookkeeping from waking a wait.
- Keep sent Goal messages unchanged in provider requests so continuations and goal changes can reuse the cached prefix. New custom Goal controls for an inactive goal are cancelled once at delivery. User messages are not rewritten, and existing JSONL is not migrated.
- Remove repeated custom Goal controls only from compaction input copies. Keep objectives, user messages (including pasted Goal markers), substantive work, and compaction boundaries. Custom summarizers opt in by loading after Goal or emitting `pi-codex-goal:compaction-input` before summarizing.
- After compaction, the next valid normal custom continuation includes the full saved objective, status, budget, and usage once, including across reload. Later continuations stay compact; accompanying captions, images and native normalization notes are preserved.
- Use public native custom messages with per-delivery goal/generation/lifecycle metadata for every automated Goal follow-up. Remove text-marker ownership, transport envelopes and user-follow-up workarounds; genuine literal markers remain ordinary user data. Stale, cancelled, replaced and replayed deliveries cannot inherit current ownership.
- **Intentional behavior changes, approved by the owner:** automated Goal follow-ups are no longer editable through Alt+Up and no longer reset exhausted native overflow recovery. Genuine user queue editing/drafts/images and user recovery remain native. Goal pauses with an explanation when recovery is exhausted; use a genuine user message after reducing context or switching models, then `/goal resume`. No new host API or support-floor change.

## 0.6.1 - 2026-10-12

- Keep user-prompt bookkeeping separate from custom-message starts on newer Pi hosts, preventing hidden goal continuations and notifications from throwing before a run starts.
- Preserve active, superseded, stale, and budget-limited custom work through native lifecycle bookkeeping, with subsequent ordinary user input verified on both supported hosts.
- Type user-start fixtures against both the released official Pi event and the newer fork's discriminated event contract.
- Refresh the installation, controls, recovery, and headless-use documentation; make completion-audit prompt helpers internal without changing their prompt text.

## 0.6.0 - 2026-10-01

- Raise the documented supported floor and exact development Pi cohort to 1.0.0 with host TypeBox 1.3.27; preserve optional host-owned runtime peers.
- Refresh shared qualification to immutable helper f2a480f00d45cdbd8595090b79aee107c4d88098; qualify ordinary standalone source and native SDK/Git/packed CLI lifecycle locally without model credentials.
- Always qualify official Pi 1.0.0 in CI; record older maintained forks as unattempted rather than requiring obsolete fork-only APIs. Remove dropped-fork test stubs.
- Preserve deliberate guarded per-loop continuation and native final settlement, cancellation, blocked/paused recovery, compact/retry and legacy journal semantics; do not introduce a new state engine or dropped fork APIs.
- Add real native repeated-tool-call-ID and boundary-commit-order accounting coverage, proving current response usage and completion receipts remain exactly once.
- Attribute native nested goal-tool status changes to their calling assistant response, including repeated IDs and multiple children without double-counting completion.
- Replace obsolete working-session checkpoint claims with the complete supported native durable-recovery/accounting contract; reserve a non-reused 0.6.0 release for the existing npm/GitHub channels.

## 0.5.0 - 2026-10-01

- Add `PI_CODEX_GOAL_TOKEN_BUDGET_POLICY` to configure the minimum new explicit token budget or disable explicit budgets entirely. Enforce the policy in the tool schema and execution boundary without changing saved goals (#51).
- Add model-declared blocked goals with dependency reasons, durable state, cancellation of automatic goal work, and enforced explicit `/goal resume` before completion (#62). Preserve status-changing response accounting and budget limits.
- Pin the development Pi cohort to 0.99.1 and update development TypeBox to 1.3.34 without mixing Pi cohort versions; preserve runtime peers, Node/Pi minimums, goal formats and production lifecycle behavior.
- Verify native goal continuation after successful-stop overflow compaction on current official and fork hosts without adding a settlement fallback (#53, #54).
- Update the shared compatibility workflow to its immutable v1.0.1 pin (#82).
- Migrate native tool-context fixtures and verify real compaction/retry settlement, cancellation, headless reload and explicit resume without provider credentials.
- Preserve existing journal bytes and unchanged goal entries while allowing native startup metadata on reload. Document the fork's conservative live-checkpoint sleep limitation.

## 0.4.1 - 2026-09-26

- Ship the TypeScript extension source in the npm artifact instead of a precompiled `dist/`, matching Git installs. Pi's bundled loader starts it as fast as the compiled output, so the build step, `tsconfig.build.json`, and the JavaScript entry are removed. Runtime behavior is unchanged from 0.4.0.

## 0.4.0 - 2026-09-26

- Require Node.js 24 and qualify against official Pi 0.87.1 and the maintained fork; the development toolchain moves to TypeScript 7, `@types/node` 24, typebox 1.3.34, and npm 12.
- Run tests with Node's native type stripping instead of `tsx`; the published `dist/` is still precompiled for faster Pi startup, now without declaration files or source maps.
- Remove the local Crabbox platform-smoke tooling, which hosted CI qualification replaces, and stop shipping release tooling and docs in the npm artifact.
- Reject completion from an old response after `/goal` replaces its goal, leaving the replacement active for its own work.
- Include the assistant response calling `update_goal` in the final token report, without charging a replacement goal for a response generated for its predecessor.

## 0.3.1 - 2026-09-22

- Align the native host test fixtures with Pi 0.87's registered tool definitions and session projection, and qualify official and fork hosts in one CI job. Runtime behavior is unchanged from 0.3.0.

## 0.3.0 - 2026-09-07

- Require new explicit goal token budgets to be integers of at least 500,000, including replacements. Smaller budgets are rejected rather than raised; omitted budgets remain unlimited and existing saved budgets stay unchanged.
- Run the model-backed platform smoke through the installed Pi package's declared CLI executable, including the bundled CLI in newer Pi releases.

## 0.2.1 - 2026-09-05

- Precompile the published npm extension to NodeNext ESM during `npm pack` and `npm publish`, so Pi loads `dist/index.js` instead of transpiling the TypeScript module graph at startup.
- Exclude runtime TypeScript sources from the npm artifact while retaining declarations, source maps, prompts, documentation, and release-smoke tooling.
- Keep Git and local directory installs build-free using Pi's native directory index selection, with exactly one source extension even when local build output exists.

## 0.2.0 - 2026-08-06

- Raise the minimum supported Pi version to 0.84.0 and pin the development/type-validation baseline to the exact 0.84.0 release.
- Align the SDK runtime smoke with Pi 0.84.0's public `Agent.streamFunction` API and use current pi-ai root exports instead of the compatibility subpath.
- Align the extension test harness with Pi 0.84.0's `registerMarkdownTransformer()` and read-only `scopedModels` context contracts, and serialize the mutating goal tools because they share one session state machine.
- Audit the full repository against every Pi 0.84.0 breaking change; the extension does not use JSON/RPC streaming, model-auth forwarding, dynamic providers, pi-agent-core harness sessions, custom harness filesystems, or remote sessions, so those migrations require no runtime compatibility code.
- Require Pi 0.84.0 or later in install and compatibility documentation while retaining optional wildcard Pi peers as required by Pi package loading.
- Refresh the development lockfile, including the patched `protobufjs` 7.6.5 transitive dependency.

### Validation

- Ran `npm run verify` and a clean public-registry `npm ci && npm run verify` under Pi 0.84.0: `tsc --noEmit`, 6 platform-smoke checks, and 333 regular tests passed in each run.
- Ran `npm audit --omit=optional` with no vulnerabilities and `npm publish --dry-run --ignore-scripts --registry=https://registry.npmjs.org`; both passed.
- Packed the release and installed it project-locally with an isolated Pi 0.84.0 executable/config, verified extension and prompt discovery over RPC, and completed a tmux model-backed `/goal` flow that created and read an exact file, called `get_goal`, called `update_goal`, and rendered the final fullscreen `Goal achieved` status.
- The Crabbox macOS/Ubuntu/native-Windows matrix could not start on this shared host: its doctor stopped before every product suite because Crabbox, model-auth environment, localhost SSH, and Parallels `prlctl` were unavailable. No Crabbox product test ran or failed; the matrix remains required and unchanged for capable environments.

## 0.1.39 - 2026-07-28

- Pause active goals when a hidden continuation run only calls `get_goal` / namespaced `*__get_goal` and makes no actionable progress, so blocked status-inspection loops stop and surface `/goal resume` attention instead of spinning forever (#47).
- Document that goal token budgets intentionally count only active-goal assistant-turn `input`+`output`, and do not track Pi 0.81+ host session totals that also include tool, compaction, and branch-summary usage.

### Validation

- Ran `npm run verify` under Pi 0.80.10: `tsc --noEmit`, 6 platform-smoke checks, and 333 regular tests passed.
- Ran the Crabbox release matrix on macOS, Ubuntu, and native Windows; every packed-package build/install, model-backed goal runtime smoke, and lease-cleanup assertion passed.
- Ran `npm audit --omit=optional` (2 transitive advisories in optional Pi-hosted deps, no direct package deps), `npm publish --dry-run --ignore-scripts`, and an isolated Pi install from the packed tarball; dry-run and install checks passed.

## 0.1.38 - 2026-07-19

- Make Pi the sole compaction owner: remove the extension's hardcoded 50k `turn_end` trigger so Pi's effective compaction settings determine threshold behavior and host/extension races cannot produce `Already compacted` or interrupt an active goal.
- Preserve goal accounting, persistence, recovery, and guarded continuation through Pi's `session_before_compact` and `session_compact` lifecycle events, including host overflow retries and late pre-compaction results.
- On Pi hosts that only check thresholds between low-level runs, a large mid-run tool result can still cause one overflow request before Pi compacts and retries; the extension no longer preempts that request because Pi 0.80.10 exposes no atomic ownership or active-settings API.
- Update the development and documented compatibility baseline to Pi 0.80.10.

### Validation

- Ran `npm run verify` under Pi 0.80.10: `tsc --noEmit`, 6 platform-smoke checks, and 329 regular tests passed.
- Ran the Crabbox release matrix on macOS, Ubuntu, and native Windows; every packed-package build/install, model-backed goal runtime smoke, and lease-cleanup assertion passed.
- Ran `npm audit --omit=optional`, `npm publish --dry-run --ignore-scripts`, and an isolated Pi install from the packed tarball; all passed.

## 0.1.37 - 2026-07-16

- Migrate the SDK runtime smoke from removed `AuthStorage`/`ModelRegistry` session options to the Pi 0.80.9 `ModelRuntime` contract with an in-memory credential store, and refresh the local development lock while preserving wildcard runtime peers.

## 0.1.36 - 2026-07-14

- Refresh the local development lock and documented compatibility baseline to Pi 0.80.7; deliberate per-run `agent_end` continuation handling remains unchanged.

## 0.1.35 - 2026-07-11

- Update the development and documented compatibility baseline to Pi 0.80.6 after auditing current lifecycle, tool, persistence, session replacement, compaction, queued-work, concurrency, and TUI contracts.
- Preserve deliberate per-low-level-run `agent_end` continuation handling; add regression coverage proving `agent_settled` does not replace that hook.

## 0.1.34 - 2026-07-06

- Proactively compact mid-run: when a tool-use turn ends during an active goal with estimated context usage within 50k tokens of the context window, trigger host compaction immediately instead of waiting for the run boundary. Closes the gap where long autonomous runs grew past the context window mid-run and died on hard overflow errors (the pi host only checks its compaction threshold between runs). The compaction-triggered abort does not pause the goal; the existing `session_compact` continuation path resumes it, and a failed proactive compaction pauses the goal for user attention.
- Add a guarded continuation fallback for `session_compact({ willRetry: true })` when the host promises a retry but no `agent_start` arrives, including an SDK runtime smoke test that exercises the real extension runner.

### Validation

- Ran `npm run verify` under pi `0.80.3`: `tsc --noEmit`, 6 platform-smoke checks, and 332 regular tests, all passing.
- Ran `npm run smoke:platform:all` under pi `0.80.3`; doctor passed and macOS, Ubuntu, and native Windows target suites completed successfully.
- Ran `npm audit --omit=optional` and `npm publish --dry-run`, both passing.

## 0.1.33 - 2026-07-01

- Execute the structural audit remediation backlog: consolidate runtime reload/resume boundaries, simplify stale queued-work cleanup paths, centralize platform-smoke build orchestration, and reduce prompt/test source-of-truth drift.
- Add minimal GitHub Actions verification for Node 24 `npm ci` plus `npm run verify` on `push` and `pull_request`, while keeping Crabbox as the local release platform gate.
- Update the local pi development baseline to `@earendil-works/*` `0.80.3`.

### Validation

- Ran `npm run verify` under pi `0.80.3`: `tsc --noEmit`, 6 platform-smoke checks, and 318 regular tests, all passing.
- Ran `npm run smoke:platform:all` under pi `0.80.3`; doctor passed and macOS, Ubuntu, and native Windows target suites completed successfully.

## 0.1.32 - 2026-06-26

- Auto-resume goals paused by recognized provider usage-limit or quota errors with a conservative runtime-only retry timer.
- Add `/goal resume cancel` to stop a pending provider-limit auto-resume while leaving manual `/goal resume` available.
- Keep auto-resume safe across busy sessions, user input, session shutdown, goal replacement, completion, and repeated provider-limit failures.

### Validation

- Ran `npm run verify` under pi `0.80.2`: `tsc --noEmit`, 6 platform-smoke checks, and 312 regular tests, all passing.
- Ran `npm run smoke:platform:all` under pi `0.80.2`; doctor passed and macOS, Ubuntu, and native Windows target suites completed successfully.

## 0.1.31 - 2026-06-24

- Update the local pi development baseline to `@earendil-works/*` `0.80.2` so typecheck fidelity matches the installed runtime pi release.
- Stop hard-coding the published npm version in the README compatibility note so reproducibility guidance does not drift between releases; update the baseline to Pi `0.80.2`.
- Re-baseline the structural audit record to `0.1.30` / `0.80.2` and refresh its summary and validation evidence.
- Document the intentional steady-state cost of the 1 Hz footer status refresh for active goals.

### Validation

- Ran `npm run verify` under pi `0.80.2`: `tsc --noEmit`, 6 platform-smoke checks, and 304 regular tests, all passing.
- Ran `npm run smoke:platform:doctor` and `npm run smoke:platform:all` (macOS, Ubuntu, native Windows) under pi `0.80.2`; doctor reported 0 failures and every platform-build, goal-runtime-smoke, and lease-cleanup assertion suite passed on all three targets.

## 0.1.30 - 2026-06-23

- Update the local pi development baseline to `@earendil-works/*` `0.80.1` after reviewing the Pi 0.80.0 and 0.80.1 changelogs plus current extension/package/security docs.
- Move `@earendil-works/pi-ai` source imports to `@earendil-works/pi-ai/compat`, matching the Pi 0.80 source typechecking migration guidance.
- Refresh README compatibility notes for the Pi `0.80.1` / Node 24 release baseline.

### Validation

- Package published to npm as `0.1.30`. Reproduce the release gate with `npm run verify` and `npm run check:platform-smoke` under the `0.80.1` baseline recorded above.

## 0.1.29 - 2026-06-22

- Remove a stale exact Pi version from a recovery-code comment so source guidance points at the current host retryable-error contract instead of an old Pi baseline.

### Validation

- Ran `npm run verify` under pi `0.79.10`.

## 0.1.28 - 2026-06-22

- Update the local pi development baseline to `@earendil-works/*` `0.79.10` after reviewing the Pi `0.79.10` changelog, extension docs/types, package docs, project-trust docs, and compaction docs.
- Use Pi `0.79.10` `session_compact.willRetry` metadata so overflow compactions that will be retried by the host do not schedule extension fallback continuations.
- Refresh compact/shutdown runtime test fixtures to include current Pi compaction retry metadata and shutdown reasons.
- Fix the platform-smoke Crabbox runner/test harness so fake `.cmd` Crabbox binaries and warmup-secret redaction checks work during native Windows verification.
- Refresh vulnerable dev transitive lockfile entries flagged by `npm audit`.
- Remove the obsolete `.pi-fleet-tested-version` marker; the release baseline now lives in package metadata and docs.
- Update README compatibility notes for the Pi `0.79.10` / Node 24 release baseline.

### Validation

- Ran `npm run verify` under pi `0.79.10`.
- Ran `npm run typecheck` under pi `0.79.10`.
- Ran `npm test` under pi `0.79.10`.
- Ran `npm run check:platform-smoke` under pi `0.79.10`.
- Ran `npm run smoke:platform:doctor` and `npm run smoke:platform:all` under pi `0.79.10`.
- Ran `npm audit --omit=optional`.

## 0.1.27 - 2026-06-15

- Raise the source-tree package Node engine floor to Node 24 so package metadata matches the platform-smoke validation baseline for the next release.
- Refresh the structural audit to the current 0.1.26 baseline and align README/AGENTS audit links.
- Avoid duplicate platform-smoke test execution during `npm run verify` by moving the platform-smoke assertion file under the `check:platform-smoke` script only.
- Narrow runtime event registration typing to the event-handler interface.
- Update the local pi development baseline to `@earendil-works/*` `0.79.4` and refresh the platform-smoke model baseline to `zai/glm-5.2`.

### Validation

- Ran `npm run verify` under pi `0.79.4`.

## 0.1.26 - 2026-06-10

- Resume active goals after host context-overflow auto-compaction when Pi compacts successfully but no host retry turn starts, avoiding sessions that only continue again after `/reload`.
- Add regression coverage for the host-overflow post-compaction fallback and for avoiding duplicate continuations when the host retry turn does start.
- Update the documented Pi release baseline to `@earendil-works/*` `0.79.1`.
- Add a fast interactive `/goal` smoke path and tmux CSI-u Enter automation guidance to the README and platform smoke docs.
- Strengthen the model-backed platform runtime smoke so it requires built-in `read` tool verification before goal completion.

## 0.1.25 - 2026-06-08

- Update the local pi development baseline to `@earendil-works/*` `0.79.0` and refresh the npm lockfile after reviewing the Pi `0.79.0` changelog, extension docs, package docs, SDK/RPC docs, and current project-trust examples.
- Make release smoke commands explicit about Pi `0.79.0` project trust by passing `--approve` for isolated project-local package install, list, and non-interactive runtime smoke paths.
- Update platform-smoke regression checks and docs so future release gates catch missing trust approval flags before packed package validation runs.

## 0.1.24 - 2026-06-04

- Update the local pi development baseline to `@earendil-works/*` `0.78.1` and refresh the npm lockfile after reviewing the Pi `0.78.1` changelog, extension docs, package docs, and current examples.
- Add the new Pi extension context fields to the runtime test harness so tests stay aligned with Pi `0.78.1` `ctx.mode` and command `ctx.getSystemPromptOptions()` APIs.
- Confirm the goal extension remains forward-open for pi installs through optional wildcard pi runtime peers; Pi `0.78.1` is documented as the tested suggested floor, not a hard install requirement.

## 0.1.23 - 2026-06-04

- Add `/goal copy` to copy the current goal objective for active, paused, budget-limited, or completed goals.
- Allow explicit `create_goal` replacement of non-complete goals and teach `/create-goal` to use it so users do not have to clear existing goals first.
- Strengthen Windows doctor readiness with a disposable Crabbox clone SSH/tool probe when the stopped Parallels template has no live IP, while skipping that extra disposable probe during the full platform-smoke gate so the real Windows test lease is opened only once.

## 0.1.22 - 2026-06-02

- Tighten test-only TypeScript casts around goal state and recovery runtime harnesses.
- Make the recovery runtime generic over its context so tests can use the minimal status context they exercise.
- Add a type-hygiene regression check for banned TypeScript escape hatches such as double assertions, `as any`, `as never`, `any` annotations, and suppression comments.

## 0.1.21 - 2026-06-01

- Add a Crabbox-backed release gate for macOS, Ubuntu Linux, and native Windows.
- Prove releases through packed package install, `pi install`, `pi list`, and a real model-backed goal runtime smoke on every required platform.
- Add `check:platform-smoke` to the normal verification path and make `smoke:platform:all` run doctor before any target suite.
- Strengthen platform doctor checks for Crabbox providers, Windows Parallels template/snapshot readiness, repository hygiene, package contents, auth presence, artifact redaction, and lease cleanup evidence.

## 0.1.20 - 2026-05-31

- Defer active-goal continuations queued by `session_compact` until the compaction event has unwound, avoiding nested prompt/auto-compaction races in Pi’s compaction lifecycle.
- Accelerate pending idle continuation retries after compaction so length-stop recovery resumes promptly once the host is idle.
- Ignore stale compact usage snapshots during reconstruction so old runtime entries cannot rewind usage, reactivate completed goals, or downgrade budget-limited goals.
- Expand regression coverage for reported long-session failures: host retry cancellation, duplicate `session_compact` coalescing, shutdown cancellation, host overflow suppression, and stale runtime usage entries.

## 0.1.19 - 2026-05-31

- Add the `/create-goal` prompt template to the package and document it as the recommended way to create high-quality goals from plain tasks.
- Treat `exceeded request buffer limit while retrying upstream` as a retryable transient provider failure so active goals stay active with pending recovery instead of being paused.
- Allow `/goal resume` to queue a user-start continuation when an already-active goal is waiting for post-overflow user-start recovery, avoiding misleading “Only paused goals can be resumed” dead ends.
- Suppress duplicate hidden continuations while an extension-injected user continuation is passing through compaction, avoiding nested prompt errors like “Agent is already processing a prompt.”
- Persist runtime-only usage updates as compact usage snapshot entries after the initial goal snapshot so long active sessions no longer append the full objective on every runtime flush.

## 0.1.18 - 2026-05-29

- Updates the local pi development baseline to `@earendil-works/*` `0.78.0` and refreshes the npm lockfile after reviewing the Pi `0.78.0` changelog.
- Confirms the goal extension remains compatible with Pi `0.78.0` extension and package APIs; no runtime code changes were needed.

## 0.1.17 - 2026-05-29

- Aligns the budget-limit steering prompt with the public `budgetLimited` status spelling.
- Documents that default-branch source installs may include unreleased changes beyond the latest npm/tagged release.
- Adds a copy-pasteable interactive Cursor Composer 2.5 `/goal` smoke test and documents that `pi -p '/goal ...'` is not a reliable slash-command smoke path.
- Stops refreshing the latest active hidden goal continuation during provider-context rewriting, preserving prompt-cache stability while still superseding older continuations.
- Includes README-linked `AGENTS.md` and `docs/CODEBASE_AUDIT.md` in npm packages, switches pinned install examples to version placeholders, and synchronizes audit/recovery baseline notes with Pi `0.77.0`.

## 0.1.16 - 2026-05-28

- Adds `docs/CODEBASE_AUDIT.md` with a 2026-05-28 structural health report and remediation record.
- Adds project `AGENTS.md` and documents `npm run verify` in the README Development section.
- Extracts stale queued-work reducer lifecycle default tables into `stale-queued-work-reducer-defaults.ts`.
- Ignores local `.debug/` Cursor SDK event artifacts in `.gitignore`.
- Updates the local pi development baseline to `@earendil-works/*` `0.77.0`, keeps pi runtime packages as optional wildcard peers, and leaves no pi/Node upper-bound metadata that would block future pi releases at install time.

## 0.1.15 - 2026-05-27

- Refactors the goal runtime monolith into focused modules for clearer lifecycle ownership, event handling, and continuation orchestration.
- Narrows runtime handler dependency interfaces so input/context, turn, agent, and session handlers only receive the lifecycle ports they use.
- Moves goal transition effect application into a focused effect module so transition planning stays centered on goal snapshots and persistence decisions.
- Reworks the stale queued-work reducer around per-lifecycle default transition tables and focused state reducers, keeping no-op handling centralized while preserving explicit exceptional transitions.
- Removes the queued provider-context rewrite type assertion by returning typed provider-context rewrite intersections and clarifies the message normalization boundary comments.
- Hardens stale queued-work cleanup across abort, delayed terminal events, and continuation boundaries so stale work is consumed without mutating replacement-goal accounting.
- Tightens runtime continuation scheduling, recovery sequencing, and persistence/accounting handoff behavior with expanded regression coverage around lifecycle edge cases.
- Updates the local pi development baseline to `@earendil-works/*` `0.76.0` and refreshes the npm lockfile.
- Aligns recovery retry classification with Pi 0.76.0 so terminal quota, billing, and provider-limit errors do not stay pending for host retries even when they include `429` wording.
- Validates the cutover with the existing typecheck/test suite plus package metadata and dry-run pack checks.

## 0.1.14 - 2026-05-26

- Widens the package Node engine range to support Node 22.19.0 through Node 26.x.

## 0.1.13 - 2026-05-26

- Bounds hidden goal continuation provider context by superseding older active-goal continuations with short bookkeeping markers, refreshing only the latest continuation, and using compact auto-continuation prompts after `/goal` start or resume.
- Stops provider-error continuation retry storms by skipping immediate hidden requeues on `stopReason: "error"`, auto-compacting on context-window overflow when available, using bounded backoff for transient failures, and pausing with a recoverable `/goal resume` path when recovery is exhausted.
- Makes goal lifecycle transitions terminal and idempotent: duplicate `update_goal complete` calls no longer append extra session entries, completed goals cannot be paused or resumed, and runtime/compaction skips unchanged goal snapshots.
- Coalesces runtime goal persistence so repeated tool completions and unchanged compaction snapshots do not append full goal entries on every event; live footer usage stays current, and turn boundaries, shutdown, budget crossings, and bounded long-run intervals flush pending accounting to session history.
- Allows `create_goal` to replace a completed goal and clarifies recovery via `/goal <objective>` or `/goal clear`.
- Surfaces failed goal tool calls as real pi tool errors by throwing from tool handlers.

## 0.1.12 - 2026-05-23

- Updated the local pi development baseline to `@earendil-works/*` `0.75.5`, refreshed Node/tsx tooling, and regenerated the npm lockfile.
- Reviewed the pi `0.75.5` changelog and package guidance; the goal extension remains compatible with current extension lifecycle and package install/update behavior.

## 0.1.11 - 2026-05-21

- Cancels stale hidden goal continuations before they can reach the model after a goal is completed, cleared, or replaced.
- Keeps stale abort cleanup from charging tokens, pausing active replacement goals, persisting extra entries, or requeueing continuations during compaction and shutdown.
- Allows normal interactive and RPC prompts that paste continuation marker text to pass through instead of being treated as hidden extension follow-up work.
- Adds regression coverage for stale queued work across missing or delayed `agent_end`, late stale terminal events, compaction cleanup, and pasted marker input sources.

## 0.1.10 - 2026-05-18

- Updated the local pi package baseline to `@earendil-works/*` `0.75.3` and refreshed the npm lockfile.
- Removed tracked CueLoop runtime state from the package and ignored local `.cueloop/` artifacts.

## 0.1.9 - 2026-05-09

- Escapes goal objectives in hidden continuation and budget-limit prompts before embedding them in XML-style untrusted blocks.
- Keeps budget-limited goals from being paused or resumed back to active while they remain at or over budget.
- Sends a one-shot hidden budget-limit steering message when token accounting crosses the configured budget.
- Keeps ordinary user prompts from silently reactivating paused goals; session resume now prompts before restarting a paused goal.
- Returns Codex-shaped goal tool responses with `remainingTokens` and completion budget reports.
- Prevents tokens from an old in-flight turn from being charged to a replacement goal.
- Updates `/goal` summary and footer labels toward Codex-style status wording while retaining this package's 8000-character objective limit.

## 0.1.8 - 2026-05-07

- Migrates the local pi development baseline and peer metadata from deprecated `@mariozechner/*` packages to maintained `@earendil-works/*` `0.74.0`.
- Regenerates the npm lockfile against the current stable dependency graph.

## 0.1.7 - 2026-05-07

- Keeps active goals continuing after auto-compaction, including length-stop compactions.
- Prevents stale queued goal continuations from running after a goal is completed or changed.
- Strengthens completion-audit prompts and update-goal guidance so goals are marked complete only after verified completion.
- Avoids duplicate persisted completion entries from `update_goal`.

## 0.1.6 - 2026-05-06

- Clarifies README install commands for npm, pinned npm, GitHub, and pinned GitHub package installs.

## 0.1.5 - 2026-05-06

- Counts goal tokens from completed assistant input plus output usage instead of `usage.totalTokens`.
- Excludes cache read and cache write accounting channels from goal token budgets so cached provider tokens do not inflate sent and received totals.

## 0.1.4 - 2026-05-06

- Pauses active goals when pi reports an aborted assistant turn, including user Esc aborts.
- Resumes paused goals automatically on the next user-driven agent start, while keeping `/goal resume` available.
- Prevents aborted turns from immediately queueing hidden continuation messages.

## 0.1.3 - 2026-05-06

- Corrects the README behavior summary to describe completed assistant turn token accounting.

## 0.1.2 - 2026-05-06

- Counts completed assistant turn usage via pi's `usage.totalTokens` instead of using context-window deltas, so goal token totals track tokens sent and received across compaction.
- Keeps elapsed-time accounting stable before and after compaction while continuing to persist active goal state.

## 0.1.1 - 2026-05-06

- Marks pi runtime peer dependencies as optional so `pi install npm:pi-codex-goal` stays lightweight while still documenting the extension runtime contract.

## 0.1.0 - 2026-05-06

- Initial public release.
- Adds Codex-style `/goal` tracking for pi.
- Adds model-callable `get_goal`, `create_goal`, and `update_goal` tools.
- Persists goal state in pi session custom entries for resume, reload, fork, tree navigation, and compaction.
- Starts and resumes goals with hidden follow-up messages so active objectives keep moving.
- Shows live elapsed active time and compact/exact token counts in the pi footer.
