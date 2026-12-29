# TX-319: Changelog and GitHub releases Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every throng-agent `v*` tag gets a `CHANGELOG.md` section written by the release skill and a GitHub release created by `publish.yml` from that section.

**Architecture:** One root `CHANGELOG.md`, newest first, one `## vX.Y.Z (YYYY-MM-DD)` section per tag. The release skill writes the section from merged PRs, commits it on `main`, and tags that commit. A new `release` job in `publish.yml` runs after `image`, extracts the section with `awk`, and runs `gh release create` with the tarball attached. Changesets are removed entirely.

**Tech Stack:** GitHub Actions, `gh` CLI, `awk`, npm workspaces. No application code changes.

**Spec:** `docs/superpowers/specs/2026-12-29-tx-319-release-changelog-design.md`

## Global Constraints

- The changelog heading is exactly `## vX.Y.Z (YYYY-MM-DD)`: the workflow matches `## <tag> ` literally, space included.
- The repo is public: no E2B template ids, build ids, team namespaces or sandbox hosts in `CHANGELOG.md`, the workflow, or the skill. Ticket ids (`TX-304`) are fine.
- README links into the repo must be absolute (`https://github.com/col/throng-agent/blob/main/...`); `scripts/check-docs.mjs` rejects relative ones.
- Backfill covers `v0.4.2`, `v0.4.3-beta.1`, `v0.4.3-beta.2`, `v0.5.0-beta.1`, `v0.5.0` only.
- `changeset version`, `changeset publish`, `npm run release` and `npm run changeset` cease to exist; no `package.json` version is bumped anywhere.
- Commit messages take the `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>` trailer. (The release skill's own changelog commit, made at release time, does not; that is the skill's rule, not this plan's.)
- Work on branch `throng/TX-319` in `col/throng-agent`.

## Review Focus

1. A tag with no changelog section (someone tags without running the skill): the `release` job must still create a release with the header line and generated notes, not fail. Pinned in Task 3 step 5.
2. Re-running `publish.yml` for a tag whose release exists: the `release` job must skip, not fail. Pinned in Task 3 step 3 (guard) and step 5.
3. `v0.5.1` vs `v0.5.10`: the extraction must not match a longer tag's heading. Pinned in Task 2 step 4.
4. A prerelease tag (`v0.6.0-beta.1`) must be flagged `--prerelease` and its header must not claim `latest`. Pinned in Task 3 step 5.
5. `npm ci` after removing `@changesets/cli` must leave `package-lock.json` consistent, or CI's `npm ci` fails. Pinned in Task 1 step 4.

---

### Task 1: Remove Changesets

**Files:**
- Delete: `.changeset/` (every file in it)
- Modify: `package.json`, `package-lock.json`, `docs/development.md`
- Modify: `docs/superpowers/specs/2026-12-29-tx-319-release-changelog-design.md` (one factual fix)

**Interfaces:**
- Produces: a repo with no `changeset` references outside `docs/superpowers/` and `.claude/skills/release/SKILL.md` (Task 4 cleans the skill).

- [ ] **Step 1: Delete the directory and the scripts**

```bash
git rm -r -q .changeset
```
In `package.json` remove the three scripts `changeset`, `version-packages` and `release`. Keep `pack:release`, `check:release` and `check:docs`.

- [ ] **Step 2: Remove the dependency through npm so the lockfile follows**

```bash
npm uninstall @changesets/cli
```
Expected: `@changesets/cli` gone from `devDependencies`; `grep -c '"node_modules/@changesets/' package-lock.json` prints `0`.

- [ ] **Step 3: Update `docs/development.md`**

In "Workspace commands": the tooling sentence becomes `Tooling is npm workspaces + [Turborepo](https://turbo.build).` and the `npm run changeset` line is removed from the code block. After the code block add one paragraph:

```markdown
Releases are described in [`CHANGELOG.md`](https://github.com/col/throng-agent/blob/main/CHANGELOG.md), one section per tag, written by the release skill (`.claude/skills/release/SKILL.md`) when the release is cut. The version lives only in the git tag.
```

- [ ] **Step 4: Verify the workspace still builds and tests from a clean install**

```bash
npm ci && npm run build && npm run typecheck && npm test && npm run check:docs
grep -rn -i changeset --exclude-dir=node_modules --exclude-dir=.git . | grep -v 'docs/superpowers/' | grep -v '.claude/skills/release/SKILL.md'
```
Expected: all four commands exit 0; the `grep` prints nothing. (The spec references in `docs/superpowers/` are history and stay.)

- [ ] **Step 5: Fix the spec's TX-304 sentence**

In the spec's section 2, replace the paragraph starting "The one note not yet in any tag" with: `Every note describes code already in a tag (the newest, claude-run-options.md, is in v0.5.0), so nothing unreleased is lost.`

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "chore(TX-319): remove Changesets

Nothing read the notes: changeset version and publish were never run and
the version lives only in the tag. CHANGELOG.md replaces them.

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 2: `CHANGELOG.md` with the backfill, and the README pointer

**Files:**
- Create: `CHANGELOG.md`
- Modify: `README.md` ("Developing" section)
- Create: `scripts/changelog-section.sh` (the extraction, shared with the workflow)
- Test: `scripts/changelog-section.test.mjs`

**Interfaces:**
- Produces: `scripts/changelog-section.sh <tag> [changelog-path]` prints the section for `<tag>` (lines after `## <tag> ` up to the next `## `, blank edges trimmed) to stdout, exits 0, prints nothing for a tag with no section. Task 3's workflow calls it. Default path `CHANGELOG.md`.

- [ ] **Step 1: Write the extraction script**

`scripts/changelog-section.sh`, `#!/usr/bin/env bash`, `set -euo pipefail`. Body is throngx's `awk` verbatim (`.github/workflows/release.yml` in `col/throngx`, step "Extract changelog section"):

```bash
awk -v tag="$1" '
  index($0, "## " tag " ") == 1 { found = 1; next }
  found && index($0, "## ") == 1 { exit }
  found {
    sub(/\r$/, "")
    if ($0 == "" && n == 0) next
    lines[++n] = $0
  }
  END {
    while (n > 0 && lines[n] == "") n--
    for (i = 1; i <= n; i++) print lines[i]
  }
' "${2:-CHANGELOG.md}"
```
`chmod +x` it. A comment at the top says it is used by `publish.yml` and why the match is literal (dots in the tag, and the trailing space so `v0.5.1` does not match `v0.5.10`).

- [ ] **Step 2: Write the failing test**

`scripts/changelog-section.test.mjs`, `node:test`, running the script with `execFileSync` against a temp file:

```js
const FIXTURE = `# Changelog

intro

## v0.5.10 (2026-12-31)

Ten.

## v0.5.1 (2026-12-30)

One.

- **A:** a.

## v0.5.0 (2026-12-29)

Zero.
`;
test("prints the section for the tag, blank edges trimmed", ...)       // "v0.5.1" -> "One.\n\n- **A:** a.\n"
test("does not match a longer tag that starts the same", ...)          // "v0.5.1" output does not contain "Ten."
test("prints nothing for a tag with no section", ...)                  // "v0.5.2" -> ""  and exit 0
test("the real CHANGELOG.md has a section for every backfilled tag", ...) // for each of the five tags, output non-empty
```

- [ ] **Step 3: Run it to see it fail**

Run: `node --test scripts/changelog-section.test.mjs`
Expected: the last test fails (no `CHANGELOG.md`); the first three pass once step 1 exists.

- [ ] **Step 4: Write `CHANGELOG.md`**

Intro exactly:

```markdown
# Changelog

What each release of throng-agent changes, newest first. The version is the git tag; the same version is the `ghcr.io/col/throng-agent` image tag and the `@throng/agent` npm version.
```

Then five sections, newest first, from the annotated tag messages (`git tag -n200 <tag>`) and dates from `git log -1 --format=%cs <tag>`:

| Tag | Date | Summary line |
|---|---|---|
| v0.5.0 | 2026-12-30 | First stable 0.5.x: the v2 agent block and Codex parity, wrapper bumps, and per-turn run options for Claude. Contains everything in v0.5.0-beta.1 plus TX-304. |
| v0.5.0-beta.1 | 2026-12-29 | Prerelease for the Codex soak: the v2 agent block and Codex parity (TX-307 A) and the wrapper bumps (TX-307 B). A minor, because the manifest contract changes. |
| v0.4.3-beta.2 | 2026-12-29 | Prerelease: the v2 agent block and Codex adapter parity (TX-307 A). |
| v0.4.3-beta.1 | 2026-12-29 | Prerelease with no agent code changes, cut to prove the staged npm release path (TA-15). |
| v0.4.2 | 2026-12-12 | Node 24 image, verified GitHub CLI download, dependency security fixes. No API or behaviour change. |

Bullets follow the spec's rules: grouped by area with a bold lead-in (**Breaking**, **Manifest**, **Claude**, **Codex**, **Image**, **npm**), breaking changes first. Rewrite the tag messages' bullets into that shape; drop the `.changeset/...` file references and the "Reviewed and needing no action" list. v0.4.3-beta.1 has a summary and no bullets.

- [ ] **Step 5: Run the test to see it pass**

Run: `node --test scripts/changelog-section.test.mjs`
Expected: 4 passed. Then `scripts/changelog-section.sh v0.5.0 | head -3` prints the v0.5.0 summary line first.

- [ ] **Step 6: README pointer**

In `README.md` under "## Developing", add a sentence: `Releases are listed in [CHANGELOG.md](https://github.com/col/throng-agent/blob/main/CHANGELOG.md) and on the [releases page](https://github.com/col/throng-agent/releases).`

Run: `npm run check:docs`. Expected: exit 0.

- [ ] **Step 7: Wire the test into CI**

In `.github/workflows/ci.yml`, job `build-test`, after the line `- run: node --test scripts/check-engine-binaries.test.mjs`, add `- run: node --test scripts/changelog-section.test.mjs`.

- [ ] **Step 8: Commit**

```bash
git add CHANGELOG.md README.md scripts/changelog-section.sh scripts/changelog-section.test.mjs .github/workflows/ci.yml
git commit -m "docs(TX-319): CHANGELOG.md, backfilled from v0.4.2, and its section extractor

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 3: The `release` job in `publish.yml`

**Files:**
- Modify: `.github/workflows/publish.yml`
- Create: `scripts/release-body.sh`
- Test: `scripts/release-body.test.mjs`

**Interfaces:**
- Consumes: `scripts/changelog-section.sh <tag>` from Task 2.
- Produces: `scripts/release-body.sh <tag> [changelog-path]` prints the release body to stdout: the header line, a blank line, then the changelog section (nothing after the blank line if there is no section).

- [ ] **Step 1: Write the failing test for the body**

`scripts/release-body.test.mjs`, `node:test`, same fixture style as Task 2:

```js
test("stable: header names the image and the moving tags, then the section", ...)
  // "v0.5.1" -> starts with "Image: `ghcr.io/col/throng-agent:0.5.1` (also tagged `latest` and `0.5`)\n\nOne.\n"
test("prerelease: header names only the exact image tag", ...)
  // "v0.6.0-beta.1" with a fixture section -> starts with "Image: `ghcr.io/col/throng-agent:0.6.0-beta.1`\n\n"
test("no section: body is the header line only", ...)
  // "v0.5.2" -> "Image: `ghcr.io/col/throng-agent:0.5.2` (also tagged `latest` and `0.5`)\n"
```

- [ ] **Step 2: Run it to see it fail**

Run: `node --test scripts/release-body.test.mjs`
Expected: FAIL, script not found.

- [ ] **Step 3: Write `scripts/release-body.sh`**

`#!/usr/bin/env bash`, `set -euo pipefail`. `TAG="$1"`, `V="${TAG#v}"`. If `$V` contains `-`, header is ``Image: `ghcr.io/col/throng-agent:$V` ``; otherwise append `` (also tagged `latest` and `$MAJOR_MINOR`)`` where `MAJOR_MINOR` is the first two dot-separated fields of `$V`. Print the header; capture `scripts/changelog-section.sh "$TAG" "${2:-CHANGELOG.md}"` (resolve the sibling script via `$(dirname "$0")`); if non-empty, print a blank line and then it. `chmod +x`.

- [ ] **Step 4: Run the test to see it pass**

Run: `node --test scripts/release-body.test.mjs`
Expected: 3 passed.

- [ ] **Step 5: Add the `release` job to `publish.yml`**

After the `npm` job (keep the file's comment style: a comment block above the job saying what it does and why it needs `image` but not `npm`):

```yaml
  release:
    needs: [pack, image]
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v5
      - uses: actions/download-artifact@v4
        with:
          name: dist-release
          path: dist-release/
      - name: Create the GitHub release
        env:
          GH_TOKEN: ${{ github.token }}
          TAG: ${{ github.ref_name }}
        run: |
          if gh release view "$TAG" --json url --jq .url 2>/dev/null; then
            echo "Release $TAG already exists; nothing to do."
            exit 0
          fi
          scripts/release-body.sh "$TAG" > body.md
          PRERELEASE=()
          case "$TAG" in *-*) PRERELEASE=(--prerelease) ;; esac
          gh release create "$TAG" --title "$TAG" --notes-file body.md --generate-notes \
            "${PRERELEASE[@]}" dist-release/throng-agent.tgz
          echo "### Released $TAG" >> "$GITHUB_STEP_SUMMARY"
          gh release view "$TAG" --json url --jq .url >> "$GITHUB_STEP_SUMMARY"
```

Also update the comment at the top of the file (the "One tarball per release" block) to mention that `release` attaches the same tarball to the GitHub release.

- [ ] **Step 6: Verify the workflow parses and the job is shaped as specified**

```bash
python3 - <<'PY'
import yaml; w = yaml.safe_load(open('.github/workflows/publish.yml'))
r = w['jobs']['release']
assert r['needs'] == ['pack', 'image'], r['needs']
assert r['permissions'] == {'contents': 'write'}
assert any('gh release create' in (s.get('run') or '') for s in r['steps'])
print('ok')
PY
```
Expected: `ok`. If `yaml` is not importable, `npx -y js-yaml .github/workflows/publish.yml > /dev/null` and the same checks by eye.

- [ ] **Step 7: Wire the test into CI and commit**

Add `- run: node --test scripts/release-body.test.mjs` after the Task 2 line in `ci.yml`.

```bash
git add .github/workflows/publish.yml .github/workflows/ci.yml scripts/release-body.sh scripts/release-body.test.mjs
git commit -m "ci(TX-319): create a GitHub release for every v* tag

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 4: Release skill

**Files:**
- Modify: `.claude/skills/release/SKILL.md`

**Interfaces:**
- Consumes: the changelog format (Task 2) and the `release` job (Task 3).

- [ ] **Step 1: Rewrite the sections the spec names** (spec section 4). Concretely:

- Intro table, `throng_agent` row: after "`npm` **stages** ...", add that job `release` creates the GitHub release from `CHANGELOG.md` with the tarball attached.
- "**The version lives only in the git tag.**" paragraph: add "`CHANGELOG.md` is the changelog, written at release time from the merged PRs; nothing else records a version."
- Settled decisions: delete the Changesets sentences from the first bullet ("The workspace packages ... leave every `package.json` version alone" becomes "The workspace packages (`@throng/agent-core`, the adapters) are bundled into that tarball and are not published separately. Leave every `package.json` version alone.") and delete the "A pending changeset is not unshipped work" bullet.
- Steps: insert **2. Write the changelog entry** with the spec's commands (`git log "$prev"..HEAD --first-parent --format='%h %s'`, `gh pr view <n> --json title,body`, commits without a PR from their messages), the format rules (heading `## vX.Y.Z (YYYY-MM-DD)`, summary sentence, bold-lead-in bullets, **Breaking:** first, prereleases get entries, "nothing to say" is summary only, public-repo rule), the commit `docs: changelog for vX.Y.Z` with no co-author trailer, `git push origin main`, and "do not pause for approval; a fix is a PR afterwards and the release body then needs `gh release edit vX.Y.Z --notes-file`". Renumber the old 2–6 to 3–7.
- Step 3 (tag): the message is one line, `git tag -a vX.Y.Z -m "vX.Y.Z — <summary>"`, the tag points at the changelog commit, nothing in between. Remove "the message is this repo's only changelog" and the `.changeset` reference.
- Step 4 (wait for the image): after the GHCR check add `gh release view vX.Y.Z --json url,isPrerelease,assets --jq '{url, isPrerelease, assets: [.assets[].name]}'`, expected `isPrerelease` matching the tag and `["throng-agent.tgz"]`; say the `release` job is not the gate for a template pin either.
- Step 7 (report): include the changelog entry text and the release URL.
- First release section, step 2: add "(the same tarball is attached to the GitHub release)".
- Gotchas table: add rows "Heading not exactly `## vX.Y.Z (date)`" (empty release body; fix with `gh release edit`), "Entry committed after tagging" (the release job reads the tagged commit; roll forward), "Tag message as changelog" (it is one line now; the detail is in `CHANGELOG.md`).
- Red flags: remove the `changeset version` line; add "About to tag without a `CHANGELOG.md` section for that exact version", "About to tag a commit other than the changelog commit", "About to write a changelog entry on a branch other than `main`".

- [ ] **Step 2: Verify**

```bash
grep -c -i changeset .claude/skills/release/SKILL.md     # 0
grep -n '^### ' .claude/skills/release/SKILL.md            # 1 Pre-flight, 2 Write the changelog entry, 3 Tag and push, 4 Wait for the image, 3a→4a Approve..., 5 Move the pin, 6 Verify the templates, 7 Report
grep -n 'gh release view' .claude/skills/release/SKILL.md  # at least one hit
```
Renumber `3a` to `4a` and every in-text reference to a step number (`step 3a`, `step 4`, `step 5`, `step 6`, `steps 1–2`) accordingly; `grep -n 'step [0-9]' .claude/skills/release/SKILL.md` and check each by eye.

- [ ] **Step 3: Commit**

```bash
git add .claude/skills/release/SKILL.md
git commit -m "docs(TX-319): release skill writes CHANGELOG.md and checks the GitHub release

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 5: Push and update the PR

- [ ] **Step 1:** `git push`, then `gh pr edit 28` with a body describing the four commits, noting that the workflow change can only be exercised by a real tag (no dev-server preview applies) and that the next release is the first to run it, and mark it ready: `gh pr ready 28`.
