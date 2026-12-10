# Publish as `@throng/agent` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rename the published npm package from `throng-agent` to `@throng/agent`, keeping the `throng-agent` command, the image name and the tarball filename unchanged.

**Architecture:** Only the release script's generated manifest changes name. Everything that refers to the *package* (checks, workflows, install directory in the image, README install line, release skill) follows; everything that refers to the *command* or the *image* stays.

**Tech Stack:** Node ESM scripts, Dockerfile, GitHub Actions, Markdown.

**Spec:** `docs/superpowers/specs/2026-12-10-publish-as-throng-agent-scoped-design.md`

## Global Constraints

- Package name: `@throng/agent`. Command (`bin`) stays `throng-agent`. Image stays `ghcr.io/col/throng-agent`. Tarball stays `dist-release/throng-agent.tgz`. Workspace `throng-agent/package.json` unchanged.
- `@throng/agent-core` stays non-private; not published by this change.
- Keep `--access public` and `publishConfig.access: public` (scoped packages default to restricted).
- Installed package dir is `$(npm root -g)/@throng/agent` (the scope directory `@throng` must be created).
- First npm release becomes `v0.4.1`.

## Review Focus

1. **The scope directory doesn't exist yet in the image.** `mkdir "$root/@throng/agent"` without `-p` fails. → Task 1 CI image test (build fails otherwise).
2. **The legacy entrypoint still imports the old path.** `/app/throng-agent/dist/index.js` must import `…/@throng/agent/dist/index.js`. → CI runs it and curls `/healthz`.
3. **Release skill commands still say `throng-agent@…`** — a user following it would `npm view` the wrong package. → Task 1 Step 4 grep.
4. **The README recipe and `check:docs` drift.** → `npm run check:docs` in Step 5.

---

### Task 1: Rename the published package

**Files:**
- Modify: `scripts/pack-release.mjs` (generated manifest `name`; comments), `scripts/check-release-tarball.mjs:47` (expected name), `scripts/check-docs.mjs:29` (`INSTALL_REGISTRY`), `scripts/check-installed-tree.mjs:7,11` (comments)
- Modify: `.github/workflows/publish.yml:102-116`, `.github/workflows/ci.yml:125,128`
- Modify: `throng-agent/Dockerfile:55,70-91`, `throng-agent/test/ubuntu.Dockerfile:5,12`
- Modify: `README.md:35` (and any other install mention), `.claude/skills/release/SKILL.md`

- [ ] **Step 1: RED — the checks expect the new name.** Change `check-release-tarball.mjs` to expect `@throng/agent` and `check-docs.mjs` `INSTALL_REGISTRY` to `RUN npm install -g @throng/agent && throng-agent setup`. Run `npm run build && npm run pack:release && npm run check:release; npm run check:docs`. Expected: both FAIL naming the old value.

- [ ] **Step 2: GREEN — rename.**
  - `pack-release.mjs`: manifest `name: "@throng/agent"`; comments that say `npm install -g throng-agent` → `@throng/agent`.
  - `README.md`: the recipe line becomes exactly `RUN npm install -g @throng/agent && throng-agent setup`; any prose install command likewise.
  - `throng-agent/test/ubuntu.Dockerfile` header comment: registry form is `npm install -g @throng/agent && throng-agent setup`.
  - `throng-agent/Dockerfile`: install dir `"$root/@throng/agent"` (`mkdir -p`), `cd` there, bin symlink `"$root/@throng/agent/dist/cli.js"`, legacy import `'import "%s/@throng/agent/dist/index.js";\n'`; comments mentioning `npm install -g throng-agent` → `@throng/agent`.
  - `ci.yml`: both `$(npm root -g)/throng-agent` → `$(npm root -g)/@throng/agent`.
  - `publish.yml`: `npm view "@throng/agent@$V" version`; message `@throng/agent@$V is already published`; comment `npm install -g @throng/agent`.
  - `check-installed-tree.mjs` comments: example dir `$(npm root -g)/@throng/agent`.
  - `.claude/skills/release/SKILL.md`: every `npm view throng-agent…` → `@throng/agent…`; table text "publishes `@throng/agent@X.Y.Z`"; the npm-`latest` gotcha's install command; **First release section retitled `v0.4.1`** with a note that `v0.4.0` was tagged and its image `0.4.0` exists but its tarball carries the old name and was never published to npm; all `0.4.0` in that section → `0.4.1` (run download, version check prints `0.4.1`, `npm install -g --prefix "$P" @throng/agent@0.4.1`, tree check on `"$P/lib/node_modules/@throng/agent"`); trusted publisher configured on the `@throng/agent` package; note that `npm publish` must be run by an account with publish rights in the `throng` org.

- [ ] **Step 3: Verify.** Run `npm run build && npm test -- --force && npm run check:docs && npm run pack:release && npm run check:release`. Expected: all pass; `tar -xzOf dist-release/throng-agent.tgz package/package.json | jq -r '.name, .bin["throng-agent"]'` prints `@throng/agent` and `./dist/cli.js`. Then `P=$(mktemp -d); npm install -g --prefix "$P" "$PWD/dist-release/throng-agent.tgz" && "$P/bin/throng-agent" --version && ls "$P/lib/node_modules/@throng/agent/dist/cli.js"` — prints `0.0.0-dev` and the path.

- [ ] **Step 4: Leftover scan.** Run `git grep -n -E "npm (install|view|publish)[^\n]*[^/@]throng-agent(@|\b)" -- . ':!docs/superpowers' ':!.changeset' | grep -v -E "throng-agent\.tgz|bin/throng-agent"` and `git grep -n "root -g)/throng-agent\|node_modules/throng-agent"`. Expected: no output (any hit is a missed rename; a hit that refers to the command or tarball file is fine — judge each).

- [ ] **Step 5: Commit and push; CI green.** `git commit -m "feat(TA-9): publish as @throng/agent"` (+ Co-Authored-By trailer); push; open a PR against `main`; `gh pr checks <n> --watch` → `build-test` and `package` pass (the image test exercises the new install dir, the shrinkwrap tree check and the legacy entrypoint).

- [ ] **Step 6: Update Throng task TA-10's prompt** (`mcp__throng__update_task`): `throng-agent@X.Y.Z`/`npm install -g throng-agent@<version>` → `@throng/agent@…`; `npm view throng-agent …` → `npm view @throng/agent …`; prerequisite "v0.4.0 has been released and published to npm" → "v0.4.1 … published to npm as `@throng/agent`".
