# Drop the a2a-wrapper fork for upstream's stable release

**Date:** 2026-12-09
**Task:** TA-9 (first step of "Publish Throng Agent to npm.js")
**Status:** Draft — awaiting approval

## Intent

throng-agent's Claude engine depends on `@col/a2a-claude`, a fork build published to
GitHub Packages. The fork has been a messy way to get changes in ahead of upstream, and
GitHub Packages requires a login for every download — which also blocks publishing
throng-agent to npmjs.com later. Upstream (`shashikanth-gs/a2a-wrapper`) cut its first
stable release in months on 2026-12-06 (`a2a-claude@1.1.0`, `@a2a-wrapper/core@3.1.0`,
`a2a-codex@2.1.0`), so now is the time to move onto it and stop consuming the fork.

## What the fork actually contains today

`main` runs `@col/a2a-claude@0.4.1-col.202610020203.d203f02`, whose build record is
upstream `main` (2026-10-02) + `feat/output-format-v2`. That branch merged upstream as
PR #46. Nothing throng-agent currently runs is fork-only.

Fork-only fixes that exist but were **never shipped** to throng-agent (so leaving them
behind is not a regression): TX-247 ambient background tasks, NUL bytes in tool output,
TX-123 graceful cancel. TX-250's SDK bump to 0.3.325 is overtaken by upstream's 0.3.337.

A scratch build of throng-agent against the upstream 1.1.1 canaries (only two
non-functional commits ahead of 1.1.0) built cleanly and passed all 503 tests with no
source changes beyond the import rename.

## Goals

- `throng-agent-claude` depends on upstream `a2a-claude`, from npmjs.com.
- `throng-agent-codex` moves to the matching upstream `a2a-codex` release.
- Installing the workspace needs no GitHub token.
- Ship it as a release on the **beta** channel and soak it before stable.

## Non-goals

- Upstreaming TX-247, the NUL fix, or re-checking TX-123 (out of scope for now).
- Publishing throng-agent to npm (the next piece of TA-9, designed separately).
- Promoting to stable.
- Retiring the fork repo or its `release/col` pipeline.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **Picked** | Pin upstream stable `a2a-claude@1.1.0` / `a2a-codex@2.1.0` exactly | Released, reproducible; later bumps are deliberate |
| | Pin the latest canary (`1.1.1-canary-…`) | Same code today, but canaries are throwaway builds |
| | Keep the fork, rebased on upstream | Keeps the registry login and the messy PR flow |

Picked because upstream now has a real release that contains everything we use.

## Changes

1. **`throng-agent-claude`**: replace `"@col/a2a-claude": "^0.4.1-col…"` with
   `"a2a-claude": "1.1.0"` (exact); rename the two imports (`src/adapter.ts`,
   `src/config/build.ts`) and the `@col/a2a-claude` mention in
   `throng-agent/src/integration/boot.test.ts`.
2. **`throng-agent-codex`**: `"a2a-codex": "^1.6.1"` → `"2.1.0"` (exact).
3. **Remove the GitHub Packages plumbing** *(my call — it exists only for `@col`)*:
   - the root `.npmrc` and the three per-package copies;
   - the Dockerfile's `--mount=type=secret,id=github_token` on `npm ci`;
   - `publish.yml`'s `github_token=${{ secrets.PACKAGES_TOKEN }}` secret and comment;
   - `ci.yml`'s `GITHUB_TOKEN` env on `npm ci`, `packages: read`, and the comment;
   - the README's GitHub Packages section and the fork wording in the package table;
   - the token step in `.claude/skills/reset/SKILL.md`.
   The `PACKAGES_TOKEN` repo secret becomes unused; deleting it is left to you.
4. **Regenerate `package-lock.json`** (this also absorbs the stray uncommitted lockfile
   diff currently sitting on `main`).
5. **Changeset** describing the switch, calling out that it carries the Claude Agent SDK
   from 0.3.286 to 0.3.337 and upstream's 1.0 internal rewrite (observable A2A
   behaviour documented as unchanged).

## Verification

- `npm ci` with no `GITHUB_TOKEN` set, then `npm run build`, `typecheck`, `test`.
- CI's creds-scripts check still passes.
- The real check is behavioural: the tests fake the SDK, so the beta soak below is what
  proves it.

## Release (after the PR merges)

Using the `release` skill: tag the next version on `main` (the last tag is
`v0.3.0-beta.1`; the exact version is confirmed with you at the time), wait for
`ghcr.io/col/throng-agent:<version>`, then bump **only** `BETA_VERSION` in
`col/throng_e2b_templates` and tag that repo. Stable stays where it is until the soak
passes.

## Left to the builder

Commit granularity, changeset wording, and README phrasing.
