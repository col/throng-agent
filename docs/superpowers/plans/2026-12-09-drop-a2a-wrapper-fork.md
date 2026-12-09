# Drop the a2a-wrapper Fork Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move throng-agent off the `@col/a2a-claude` GitHub Packages fork onto upstream `a2a-claude@1.1.0` / `a2a-codex@2.1.0` from npmjs.com, and remove every trace of the GitHub Packages token plumbing.

**Architecture:** A dependency swap plus deletion of registry auth. No runtime code changes beyond the import specifier: a scratch build against the upstream 1.1.1 canaries (two non-functional commits ahead of 1.1.0) already built and passed all 503 tests.

**Tech Stack:** npm workspaces 10.9.2, Turborepo, Changesets, TypeScript, Vitest, Docker, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-09-drop-a2a-wrapper-fork-design.md`

## Global Constraints

- `a2a-claude` pinned **exactly** to `1.1.0`; `a2a-codex` pinned **exactly** to `2.1.0` (no `^`).
- Installing the workspace must need no `GITHUB_TOKEN` and no `.npmrc`.
- Regenerate the lockfile with the repo's pinned npm: `npx -y npm@10.9.2 …`. The sandbox's npm 10.8.2 drops the `libc` fields from optional-dependency entries (that is the stray diff currently on `main`).
- Do not touch `.changeset/*.md` files other than the one this plan adds, and do not bump any `package.json` `version` (see `.claude/skills/release/SKILL.md`, "Settled decisions").
- Out of scope: TX-247, the NUL fix, TX-123, npm publishing, and stable promotion.

## Review Focus

1. **Image build after removing `.npmrc`.** The Dockerfile's build stage `COPY`s `.npmrc`; a deleted file that is still copied fails `docker build`, and CI never builds the image on PRs. It would first fail at tag time. Task 2 checks the Dockerfile by grep, and runs `docker build` if Docker is available (the authoring sandbox has none).
2. **Leftover GitHub Packages URLs in the lockfile.** Any `resolved: https://npm.pkg.github.com/...` entry makes a tokenless `npm ci` fail with 401. Task 1 asserts the count is 0.
3. **The Claude Code native binary for the image's platform.** SDK 0.3.337 ships per-platform optional packages; the image is `node:20-slim` (glibc, amd64). Task 1 asserts the lockfile carries the `linux-x64` glibc entry with its `libc` field.
4. **Tokenless install from a clean slate.** A cached `node_modules` hides registry problems. Task 2 runs `npm ci` with `GITHUB_TOKEN` unset and the npm cache pointed at an empty directory.
5. **Stale docs telling people to export a token.** Task 2 greps the repo (outside `docs/superpowers/` history and old changesets) for `@col/`, `npm.pkg.github`, `PACKAGES_TOKEN` and the reset skill's token step.

---

### Task 1: Switch both engines to upstream packages

**Files:**
- Modify: `throng-agent-claude/package.json` (dependency `"@col/a2a-claude": "^0.4.1-col.202610020203.d203f02"`)
- Modify: `throng-agent-claude/src/adapter.ts:1`, `throng-agent-claude/src/config/build.ts:1` (import specifier)
- Modify: `throng-agent/src/integration/boot.test.ts:73` (comment naming `@col/a2a-claude`)
- Modify: `throng-agent-codex/package.json` (dependency `"a2a-codex": "^1.6.1"`)
- Modify: `package-lock.json` (regenerated)
- Create: `.changeset/drop-a2a-wrapper-fork.md`

**Interfaces:**
- Consumes: nothing.
- Produces: no new symbols. `a2a-claude` exports the same `createA2AServer`, `resolveConfig`, `AgentConfig`, `ClaudeConfig`, `ClaudePermissionMode`, `ServerHandle` the adapter already imports.

- [ ] **Step 1: Swap the dependencies**

`throng-agent-claude/package.json`: remove `@col/a2a-claude`, add `"a2a-claude": "1.1.0"` (keep dependencies alphabetical). `throng-agent-codex/package.json`: `"a2a-codex": "2.1.0"`.

- [ ] **Step 2: Rename the import specifier**

`"@col/a2a-claude"` → `"a2a-claude"` in `adapter.ts` and `config/build.ts`; the boot test comment becomes `(a2a-claude)`.

- [ ] **Step 3: Regenerate the lockfile with the pinned npm**

Run: `rm -f package-lock.json && GITHUB_TOKEN= npx -y npm@10.9.2 install --no-audit --no-fund`
Expected: completes with no 401. (`.npmrc` still exists at this point but nothing resolves under `@col` any more.)

- [ ] **Step 4: Assert the lockfile is clean**

Run: `grep -c 'npm.pkg.github.com\|@col/' package-lock.json`
Expected: `0`

Run: `grep -A14 '"node_modules/@anthropic-ai/claude-agent-sdk-linux-x64"' package-lock.json | grep -A1 '"libc"'`
Expected: `"libc": [` followed by `"glibc"`.

Run: `npm ls a2a-claude a2a-codex @a2a-wrapper/core`
Expected: `a2a-claude@1.1.0`, `a2a-codex@2.1.0`, `@a2a-wrapper/core@3.1.0` deduped, no `invalid` or `missing`.

- [ ] **Step 5: Build, typecheck, test**

Run: `npm run build && npm run typecheck && npm test -- --force`
Expected: all tasks succeed; test totals at least 376 (core) + 95 (claude) + 26 (codex) + 6 (throng-agent) = 503 passing, 0 failing.

- [ ] **Step 6: Add the changeset**

`.changeset/drop-a2a-wrapper-fork.md`, matching the existing frontmatter style:

```markdown
---
"throng-agent-claude": minor
"throng-agent-codex": minor
"throng-agent": patch
---
```

Body (builder's wording) must state: the Claude engine now uses upstream `a2a-claude@1.1.0` from npmjs.com instead of the `@col/a2a-claude` fork; this carries the Claude Agent SDK from 0.3.286 to 0.3.337 and upstream's 1.0 internal rewrite, whose observable A2A behaviour is documented as unchanged; Codex moves from `a2a-codex` 1.6.1 to 2.1.0; installing no longer needs a GitHub token.

- [ ] **Step 7: Commit**

```bash
git add throng-agent-claude/package.json throng-agent-claude/src/adapter.ts throng-agent-claude/src/config/build.ts \
  throng-agent/src/integration/boot.test.ts throng-agent-codex/package.json package-lock.json .changeset/drop-a2a-wrapper-fork.md
git commit -m "feat(TA-9): depend on upstream a2a-claude 1.1.0 and a2a-codex 2.1.0"
```

---

### Task 2: Remove the GitHub Packages plumbing

**Files:**
- Delete: `.npmrc`, `throng-agent/.npmrc`, `throng-agent-claude/.npmrc`, `throng-agent-codex/.npmrc`
- Modify: `throng-agent/Dockerfile:7` (drop `.npmrc` from the `COPY` list) and `:11-12` (plain `RUN npm ci`, no secret mount)
- Modify: `.github/workflows/publish.yml:34-35,44-45` (drop the `github_token` comment and the `secrets:` input)
- Modify: `.github/workflows/ci.yml:10,15-23` (drop `packages: read`, the comment, and the `env:` on `npm ci`)
- Modify: `README.md:436` (package table row) and `:470-477` (the "Installing" section)
- Modify: `.claude/skills/reset/SKILL.md:53-56,73-74` (token step and the two token notes)

**Interfaces:**
- Consumes: Task 1's lockfile with no `@col` entries.
- Produces: nothing code-level.

- [ ] **Step 1: Delete the four `.npmrc` files**

- [ ] **Step 2: Edit the Dockerfile build stage**

Build stage becomes `COPY package.json package-lock.json turbo.json tsconfig.base.json ./` and `RUN npm ci`. Nothing else in the Dockerfile changes.

- [ ] **Step 3: Edit the workflows**

`publish.yml`: remove the two comment lines about the `github_token` build secret and the `secrets:` block; `GITHUB_TOKEN` for the GHCR login stays. `ci.yml`: `permissions` keeps only `contents: read`; `npm ci` has no `env`. Keep the creds-scripts check comment intact.

- [ ] **Step 4: Edit the README and reset skill**

README table row: `Claude Code adapter **library** over the upstream [`a2a-claude`](https://github.com/shashikanth-gs/a2a-wrapper/tree/main/a2a-claude). Exports `ClaudeEngineAdapter`; consumed by the `throng-agent` app.` (mirrors the codex row). README "Installing": a plain `npm ci`, no token. Reset skill step 5: plain `npm ci`, drop the `gh auth token` stop condition; Notes: drop the `GITHUB_TOKEN` bullet and the "token'd reinstall" wording.

- [ ] **Step 5: Grep for leftovers**

Run: `git grep -n '@col/\|npm.pkg.github\|PACKAGES_TOKEN\|read:packages\|gh auth token' -- . ':!docs/superpowers' ':!.changeset'`
Expected: no output.

Run: `grep -n 'npmrc\|secret' throng-agent/Dockerfile`
Expected: no output.

- [ ] **Step 6: Tokenless clean install, then the full suite**

Run: `rm -rf node_modules */node_modules packages/*/node_modules && env -u GITHUB_TOKEN npm ci --cache "$(mktemp -d)" && npm run build && npm run typecheck && npm test -- --force`
Expected: install succeeds without auth; same 503 passing as Task 1.

Run (mirrors CI's creds check): `test -x packages/core/dist/creds/throng-creds.sh && test -x packages/core/dist/creds/gh-shim.sh && echo ok`
Expected: `ok`

- [ ] **Step 7: Build the image, if Docker is available**

Run: `docker build -f throng-agent/Dockerfile -t throng-agent:ta9 . && docker run --rm throng-agent:ta9 node -e "import('a2a-claude').then(()=>console.log('ok'))"`
Expected: build succeeds; prints `ok`. If Docker is unavailable, say so in the handoff: the image is first built at tag time.

- [ ] **Step 8: Commit**

```bash
git add -A .npmrc throng-agent/.npmrc throng-agent-claude/.npmrc throng-agent-codex/.npmrc throng-agent/Dockerfile \
  .github/workflows/publish.yml .github/workflows/ci.yml README.md .claude/skills/reset/SKILL.md
git commit -m "chore(TA-9): remove GitHub Packages auth now nothing installs from it"
```

---

### After both tasks

Push `throng/TA-9` and open a PR against `main`. The beta release (tag, wait for the image, bump `BETA_VERSION` in `col/throng_e2b_templates`) follows the `release` skill **after the PR merges**, with the version and channel confirmed with the user at that point.
