# TX-319: Changelog and GitHub releases for throng-agent

## Intent

Every throng-agent release should leave two durable records: a section in a `CHANGELOG.md` in this
repo, and a GitHub release on the tag. Today neither exists. The annotated tag message is the only
changelog, the GitHub releases page stops at `v0.1.6` (August 2026, when they were written by hand),
and the `.changeset/` directory accumulates release notes that are never consumed. The release skill
should write the changelog entry as part of cutting the release, and `publish.yml` should create the
GitHub release from it, so the process stays one command for the person releasing.

The throngx repo's release process (TX-288) is the model: one `CHANGELOG.md`, written by the release
skill in the commit that gets tagged, extracted by the release workflow into the GitHub release body,
with GitHub's auto-generated PR list kept below it.

## Who it is for

- **People who install or pin the agent**: `npm install -g @throng/agent` users, whoever moves the
  E2B template pins in `throng-agent-e2b-template`, and the Throng control-plane developers who
  depend on the manifest contract. They read the changelog to learn what a version changes and
  whether it is safe to pin.
- **The person cutting the release.** They should not have to compose a tag message from scratch
  or remember to create a release by hand.

Unlike throngx, the audience is developers and operators, not end users. Entries name manifest keys,
wrapper versions, image bases and breaking changes. They still describe what changed for a caller,
not how the code was written.

## Goals

- Add `CHANGELOG.md` at the repo root with one section per tag, newest first, backfilled from the
  annotated tag messages for `v0.4.1` onward (the `@throng/agent` era).
- Have the release skill draft and commit the section for the new version, push it to `main`, and
  tag that commit.
- Have `publish.yml` create a GitHub release for every `v*` tag, with the changelog section as the
  body, GitHub's generated PR list below it, the image reference in the header, the release tarball
  attached, and prereleases marked as such.
- Make `.changeset/` mean "not yet released": the changelog commit deletes the changesets it folded
  in, so the "a pending changeset is not unshipped work" gotcha goes away.

## Non-goals

- Running `changeset version` or `changeset publish`, or bumping any `package.json`. The version
  still lives only in the tag.
- Retroactively creating GitHub releases for the existing tags `v0.4.1`–`v0.5.0`. They are listed
  in the backfilled changelog; a release for an old tag is one `gh release create` away if wanted.
- Any change to `throng-agent-e2b-template` or its release steps.
- Serving the changelog anywhere other than the repo and the GitHub release.

## Anti-goals

- A release is cut without a changelog entry, so the GitHub release has an empty body.
- The changelog entry and the tagged build disagree (entry committed after the tag, or for a
  different version than the tag).
- A re-run of `publish.yml` fails because the release already exists.
- The release body or changelog leaks E2B template ids, build ids, team namespaces or sandbox
  hosts. The repo is public.

## Constraints and current state

- `publish.yml` fires on `v*` tags. Job `pack` builds `dist-release/throng-agent.tgz` and uploads it
  as the `dist-release` artifact; `image` pushes `ghcr.io/col/throng-agent:X.Y.Z`; `npm` stages the
  package. No job has `contents: write`.
- `main` is not branch-protected, and the sibling template repo's release step already pushes a
  pin commit straight to `main`. So the changelog commit can go directly to `main` without a PR.
- `ci.yml` runs on every push to `main`, so the changelog commit triggers a CI run. It is docs-only,
  and `scripts/check-docs.mjs` does not read `CHANGELOG.md`, so it cannot change CI's verdict.
- The release skill's pre-flight requires `HEAD == origin/main` and green CI on `HEAD`. After the
  changelog commit, `HEAD` is one docs-only commit ahead of the commit CI verified.
- Versions are tagged from `main` only; prereleases (`vX.Y.Z-beta.N`) are also cut from `main`, go
  to GHCR and npm's `beta` dist-tag, and are what the E2B beta template pins. They are shipped
  artifacts, not branch previews.
- `.changeset/` holds 20 files. All but `claude-run-options.md` (TX-304, merged after `v0.5.0`)
  describe code already in a tag.
- The annotated tag messages for `v0.4.1`–`v0.5.0` are detailed and are the only record of those
  releases.

## Approaches

- **A. `CHANGELOG.md` written by the release skill at release time, from the pending changesets and
  the git log; `publish.yml` extracts the section into the GitHub release. (Chosen.)** Mirrors
  throngx. One file, one commit, no new tooling. The changesets stay as the per-PR practice and
  become the raw material; the skill consumes them. Trade-off: the entry is written at release time
  rather than per PR, but the changesets already carry the per-PR wording.
- **B. Adopt Changesets properly: `changeset version` generates per-package `CHANGELOG.md` files
  and bumps package versions.** Rejected. The workspace packages are not published separately and
  the version lives only in the tag; the skill's settled decisions rule this out, and the output
  would be three changelogs for one artifact.
- **C. GitHub releases only, with `generate_release_notes: true` and no `CHANGELOG.md`.** Cheapest,
  but the notes are PR titles, there is no in-repo record, and nothing describes a release for
  someone reading the tarball or the image. Rejected on its own; the generated PR list is kept
  *below* the hand-written section, as throngx does.

## Design

### 1. `CHANGELOG.md`

```markdown
# Changelog

What each release of throng-agent changes, newest first. The version is the git tag; the same
version is the GHCR image tag and the `@throng/agent` npm version.

## v0.5.1 (2026-12-30)

Per-turn model and effort switching for Claude sessions.

- **Claude:** a message may carry `urn:a2a-wrapper:run-options:v1` with `{ model, effort }` and
  that turn runs on them. The agent card lists the key under `capabilities.extensions`.

## v0.5.0 (2026-12-29)

First stable 0.5.x: the v2 agent block, Codex parity, wrapper bumps, Claude per-turn run options.

- ...
```

Rules:

- Newest first. The heading is exactly `## vX.Y.Z (YYYY-MM-DD)`. The workflow matches on
  `## <tag> ` literally, so the version must equal the tag and the space before `(` matters.
- **Summary:** first paragraph, one sentence. It is reused as the annotated tag's subject line.
- **Bullets:** one per change a caller can notice, grouped by area with a bold lead-in
  (**Manifest**, **Claude**, **Codex**, **Image**, **npm**, **Breaking**). Breaking changes come
  first and start with **Breaking:**. Internal-only changes (CI, refactors, dev docs) are left
  out unless they change what a release contains (an image base change is in; a test rename is
  out).
- **Prereleases get entries too.** They are shipped artifacts. A `-beta.N` section covers the
  changes since the previous tag of any kind. The following stable section covers the changes
  since the previous tag as well, and its summary says which betas it contains ("Contains
  everything in v0.5.0-beta.1 plus TX-304"), so a reader on stable sees the whole picture by
  reading down.
- **Nothing to say** (a release cut only to prove the pipeline, like `v0.4.3-beta.1`): summary
  only, saying so.
- Public repo: no E2B template ids, build ids, team namespaces or sandbox hosts; no customer names.
  Ticket ids (`TX-304`) are fine and are already in commit messages and tag names.

**Backfill.** The initial file holds sections for `v0.5.0`, `v0.5.0-beta.1`, `v0.4.3-beta.2`,
`v0.4.3-beta.1`, `v0.4.2` and `v0.4.1`, written from their annotated tag messages
(`git tag -n99`) and the dates from `git log -1 --format=%cs <tag>`. Earlier tags (`v0.1.x`)
predate the `@throng/agent` package and the current image; they are not backfilled, and the intro
does not promise them. *(My call.)*

### 2. `.changeset/` becomes the unreleased queue

The changelog commit deletes every changeset it folded into the new section. So after a release,
`.changeset/` holds only changes merged since that tag, and the skill no longer needs the
`git tag --contains` dance to tell shipped from unshipped.

The backfill commit on this PR does the first sweep: every changeset whose adding commit is
contained in an existing tag is deleted; the one that is not (`claude-run-options.md`) stays for
the next release to fold in. `config.json` and `README.md` in `.changeset/` stay, and
`npm run changeset` stays the way to record a note on a PR.

`changeset version` is still never run. *(My call; this changes a settled decision in the skill.)*

### 3. `publish.yml`: a `release` job

A fourth job, `release`, with `needs: [pack, image]` and `permissions: contents: write`. It runs
after the image is on GHCR, so a release record never points at an image that does not exist, and
it does not wait on `npm`, which is optional and can fail for reasons unrelated to the release.

Steps:

1. Checkout (for `CHANGELOG.md`).
2. Download the `dist-release` artifact, so the tarball can be attached. A release asset outlives
   the 90-day workflow artifact and is the byte-identical file the image and npm ship.
3. Extract the section with the same `awk` throngx uses (literal `index()` match on `## <tag> `,
   up to the next `## `, blank edges trimmed). A tag with no entry yields an empty file, not a
   failure; the body is then the header line and the generated notes, and the skill's report
   should flag it.
4. Write the body: a header line `Image: \`ghcr.io/col/throng-agent:X.Y.Z\`` (plus
   `, also tagged \`latest\` and \`X.Y\`` for a stable version, matching what `docker/metadata-action`
   did), then a blank line, then the changelog section.
5. Create the release with the GitHub CLI already on the runner, under `GITHUB_TOKEN`:
   ```bash
   gh release create "$TAG" --title "$TAG" --notes-file body.md --generate-notes \
     $( [[ "$TAG" == *-* ]] && echo --prerelease ) dist-release/throng-agent.tgz
   ```
   `--generate-notes` with `--notes-file` prepends the file to GitHub's generated PR list, which is
   the throngx layout. If the release already exists (a re-run of the workflow), skip the create and
   say so in the step log; never fail a re-run on an existing release. *(My call: `gh` rather than
   `softprops/action-gh-release`, which throngx uses, so no new third-party action is added. The
   behaviour is the same.)*

Nothing else in the workflow changes. The job summary of `release` prints the release URL.

### 4. Release skill (`.claude/skills/release/SKILL.md`)

Steps 1–3 of the skill change; 3a–6 are untouched except the report.

- **Pre-flight (step 1)** stays as is. It is run before the changelog commit, so the green-CI check
  is on the code commit.
- **New step 2: write the changelog entry.** Gather the material:
  ```bash
  prev=$(git tag --sort=-v:refname | head -1)
  git log --oneline "$prev"..HEAD
  ls .changeset/*.md            # the pending changesets: these are the notes
  ```
  Write the section under the intro of `CHANGELOG.md` in the format above, with today's date.
  Delete the changesets it covers (`git rm .changeset/<file>.md`, all of them, unless one describes
  something that is deliberately not in this release, which should not happen on `main`).
  Commit on `main` and push:
  ```bash
  git add CHANGELOG.md .changeset
  git commit -m "docs: changelog for vX.Y.Z"
  git push origin main
  ```
  No co-author trailer, as on throngx: this is bookkeeping. Do not pause for approval; the entry
  goes in the report and a fix is a normal PR afterwards (which does not update the GitHub release
  body: that needs `gh release edit vX.Y.Z --notes-file …`).
- **Step 3 (was 2): tag and push.** Still annotated, but the message is now one line, the
  section's summary: `git tag -a vX.Y.Z -m "vX.Y.Z — <summary>"`. The changelog holds the detail.
  The tag must point at the changelog commit, so this step follows step 2 without anything in
  between.
- **Step 4 (was 3): wait for the image.** Adds: after the image is verified, check the release
  exists: `gh release view vX.Y.Z --json url,isPrerelease,assets`. Expect `isPrerelease` to match
  the tag and one asset, `throng-agent.tgz`. The `release` job is not the gate for a template pin
  either; the image is.
- **Report (step 7, was 6)** includes the changelog entry text and the release URL.
- **Settled decisions** updated: changesets are consumed by the changelog commit (not by
  `changeset version`); the "pending changeset is not unshipped work" paragraph is replaced by
  "`.changeset/` holds exactly what is unreleased".
- **First release section**: step 2 ("download the `dist-release` artifact") gains the note that
  the same tarball is attached to the GitHub release. Otherwise historical and unchanged.
- **Gotchas** gains: an entry with the wrong version or heading format yields an empty release
  body; committing the entry after tagging; the tag message is no longer the changelog.
- **Red flags** gains: about to tag without a changelog section for that exact version; about to
  tag a commit other than the changelog commit; about to write an entry on a branch.

### 5. Documentation

- `docs/development.md`: the "Workspace commands" note on `npm run changeset` says the changeset is
  folded into `CHANGELOG.md` at the next release.
- `README.md`: a one-line pointer to the changelog, as an absolute GitHub URL (the README is the
  npm page, and `check-docs.mjs` rejects relative links).

## What is left to the builder

- Exact wording of the backfilled sections, from the tag messages.
- The `awk` and shell in the `release` job (copy throngx's extraction verbatim).
- Whether the existing-release check in the `release` job uses `gh release view` or the API; either
  is fine.

## Decisions I made that the reviewer may want to overturn

1. Prereleases get changelog entries and (prerelease-flagged) GitHub releases. throngx skips both
   for `-rc` tags, but throngx rc tags are branch previews; throng-agent betas are shipped versions.
2. The changelog commit deletes the changesets it folds in, making `.changeset/` the unreleased
   queue. Previously "leave `.changeset/` alone" was a settled decision.
3. Backfill covers `v0.4.1` onward only, and no GitHub releases are created for old tags.
4. The GitHub release is created with `gh release create` rather than `softprops/action-gh-release`.
5. The annotated tag message shrinks to one line.
