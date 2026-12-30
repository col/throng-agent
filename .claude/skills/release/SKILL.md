---
name: release
description: Use when the user asks to "release", "cut a release", "ship", "publish", or "bump the version" of throng-agent, or to move an E2B template pin (beta/stable) to a new agent image. Covers both the throng-agent tag and the throng-agent-e2b-template pin that consumes it.
---

# Release

Releasing throng-agent means **two repositories and two tags**. Doing only the first ships nothing E2B users run: the image sits in GHCR unused until an E2B template pins it. (The npm package, `@throng/agent`, by contrast reaches `npm install -g @throng/agent` users the moment you approve it — step 4a — with no template pin involved.)

| Repo | What a tag does |
| --- | --- |
| `throng_agent` (here) | `publish.yml` (display name "Publish image") fires on `v*`. Job `pack` builds the release tarball `dist-release/throng-agent.tgz` once, stamped with the tag's version, and uploads it as the `dist-release` artifact. Then, from that one tarball: job `image` builds `throng-agent/Dockerfile` and pushes `ghcr.io/col/throng-agent:X.Y.Z`, and job `npm` **stages** `@throng/agent@X.Y.Z` on npm (dist-tag `beta` if the version has a `-`, else `latest`, with provenance). Staging does not publish: you approve it by hand with 2FA (step 4a), and only then can anyone install it. The npm job runs only when the repo variable `NPM_TRUSTED_PUBLISHING` is `true`, and succeeds without staging if that version is already on npm. Once the image is pushed, job `release` creates the GitHub release `vX.Y.Z` from that version's `CHANGELOG.md` section (plus a header line naming the image, and GitHub's generated notes), with the tarball attached, flagged prerelease if the version has a `-`. It skips if the release already exists. |
| `throng-agent-e2b-template` (`col/throng-agent-e2b-template`, sibling) | The workflow "Build E2B template" fires on **any** tag → builds both templates, `throng-agent` (stable) from `IMAGE_VERSION` and `throng-agent-beta` from `BETA_IMAGE_VERSION`, the two pins committed in `src/template.ts` |

**The version lives only in the git tag.** No file in this repo records it — `pack:release` stamps it into the generated package manifest. Do not bump any `package.json`. `CHANGELOG.md` is the changelog, written at release time from the merged PRs; nothing else records a version.

## Settled decisions — do not re-investigate

- **A `v*` tag ships the image and stages the npm package, at the same version, from one tarball.** The image and `@throng/agent` on npm ship byte-identical files. The image goes straight to GHCR; the npm half stops at npm's staging area and waits for you to approve it (step 4a). That human approval is deliberate — it is what lets the trusted publisher keep "allow npm publish" **off**, so a `v*` tag alone cannot put code on `npm install`. Do not re-enable that toggle to skip the step. Nothing else is published by hand (except the one-off first release, below). The workspace packages (`@throng/agent-core`, the adapters) are bundled into that tarball and are not published separately. Leave every `package.json` version alone.
- **Always confirm the channel before editing pins.** Never infer it. Stable reaches every user immediately.
- The image tag is a **monotonic build counter**, not library semver — features have shipped as patches throughout `0.1.x`. Default to the next patch; confirm if the user implies otherwise.

## Inputs

Ask for whichever the user did not give:

1. **Version** — default to the next patch after `git -c versionsort.suffix=- tag --sort=-v:refname | head -1` (the `versionsort.suffix` setting ranks `v0.5.0` above its own `-beta.N` tags; without it a beta sorts first).
2. **Channel** — `beta` only, `stable` only, or both. **Always ask.** See the template repo's `README.md` / `AGENTS.md`; promotion is below.

## Steps

### 1. Pre-flight (here)

```bash
git branch --show-current              # must be main — stop if not
git fetch --tags origin
git status --short                     # no modified/staged TRACKED files
git rev-parse HEAD origin/main         # must match — HEAD must be what CI checked; step 2 adds one docs-only commit on top, and the tag goes on that
gh run list --branch main --limit 3    # CI must be green on HEAD
```

Any failure: stop and report. Do not release from a branch, from modified tracked files, or on a red CI.

**Untracked files (`??`) do not block a release** and do not need raising — a tag captures committed state only, and this repo routinely carries untracked `.claude/`, scratch and editor files. Only *modified or staged tracked* files matter, because they mean the tree differs from what CI verified.

### 2. Write the changelog entry (here)

Pre-flight ran first on purpose: the green-CI check is on the code commit, and this step adds one commit on top of it.

Gather what changed. Where you start depends on what you are releasing; run only the one `prev=` line that applies:

```bash
# Prerelease (vX.Y.Z-beta.N): since the nearest tag of any kind
prev=$(git describe --tags --abbrev=0)   # not --sort=-v:refname, which ranks v0.5.0-beta.1 above v0.5.0
# Stable (vX.Y.Z): since the previous stable tag, so the betas' changes are included
prev=$(git describe --tags --abbrev=0 --exclude='*-*')
git log "$prev"..HEAD --first-parent --format='%h %s'
gh pr view <n> --json title,body      # for each "Merge pull request #n" in that log
```

Commits that landed on `main` without a PR are described from their own messages (`git show -s <sha>`).

Write a new section in `CHANGELOG.md`, directly under the intro paragraph and above the previous newest section, in exactly the shape of the sections already there:

| Part | Rule |
| --- | --- |
| Heading | Exactly `## vX.Y.Z (YYYY-MM-DD)`, today's date. The version must equal the tag, `v` included. The `release` job matches `## vX.Y.Z ` literally, space included: any other shape gives a release with no changelog text. |
| Summary | The first paragraph: **one short paragraph on a single line**. It becomes the tag's subject in step 3, so keep it short. A stable release that follows betas says which it contains ("Contains everything in v0.5.0-beta.1 plus TX-304"). |
| Bullets | One per change a caller can notice, each starting with a bold lead-in, in this order: **Breaking**, **Manifest**, **Claude**, **Codex**, **Image**, **npm** (e.g. `- **Codex:** …`). Breaking changes always come first, as `- **Breaking:** …`. Leave out internal-only changes (CI, refactors, dev docs, test renames) unless they change what the release contains: an image base change is in. |
| Prereleases | Get entries too: they are shipped artifacts. A `-beta.N` section covers the changes since the previous tag of any kind. A stable section covers everything since the previous stable tag: it repeats, in short form, the changes from the betas it contains so the GitHub release body stands alone, while its summary still names those betas. |
| Nothing to say | A release cut only to prove the pipeline gets the summary and no bullets, saying so (see `v0.4.3-beta.1`). |
| Public repo | No E2B template ids, build ids, team namespaces or sandbox hosts, and no customer names. Ticket ids (`TX-304`) are fine. |

Then commit it on `main` and push:

```bash
git diff                                # only the new section in CHANGELOG.md
git add CHANGELOG.md
git commit -m "docs: changelog for vX.Y.Z"
git push origin main
```

If the push is rejected, someone merged after pre-flight: stop. Set the entry aside (`git reset --soft HEAD~1 && git stash`, since `git pull --ff-only` refuses while your local commit is on top), `git pull --ff-only`, re-run step 1 (including CI on the new HEAD), `git stash pop`, re-check the range and the entry against the new commits, then commit and push again. Never force-push `main`.

No co-author trailer: this is bookkeeping, like the template repo's pin commit in step 5, and it is the one push to this repo's `main` the skill makes. Do not pause for the user's approval of the text; it goes in the report. A fix afterwards is a normal PR, and that PR does not update the GitHub release, whose body was built from the tagged commit: after merging it, also run `scripts/release-body.sh vX.Y.Z > /tmp/body.md` on the updated `main` (it prints the header line and the section) and `gh release edit vX.Y.Z --notes-file /tmp/body.md`. That replaces the whole body, so GitHub's generated notes drop out unless you paste them back in.

### 3. Tag and push (here)

Tag the changelog commit you just pushed, **immediately**: nothing else goes on `main` between step 2 and this. Use an **annotated** tag whose message is one line, the new section's summary. The detail is in `CHANGELOG.md`.

```bash
git rev-parse HEAD origin/main         # must match
git log -1 --format=%s                 # must print: docs: changelog for vX.Y.Z
git tag -a vX.Y.Z -m "vX.Y.Z — <summary>"
git push origin vX.Y.Z
```

### 4. Wait for the image, and verify it exists

**Blocking.** A template build pins `fromImage(ghcr.io/col/throng-agent:X.Y.Z)` and fails deep inside E2B if the tag is not there yet.

The workflow's display name is still "Publish image", though it now also stages the npm package; the `--workflow` filter below uses that name. (npm's trusted publisher is bound to the file name `publish.yml`, not the display name.)

```bash
gh run watch $(gh run list --workflow="Publish image" --branch vX.Y.Z --limit 1 --json databaseId --jq '.[0].databaseId')
gh api /users/col/packages/container/throng-agent/versions --jq '.[0].metadata.container.tags'
```

Expect `["X.Y.Z","latest","<major>.<minor>"]` for a stable version, and just `["X.Y.Z"]` for a prerelease (`X.Y.Z-beta.N`). Note that **`latest` and `<major>.<minor>` move on every stable-version release**, including one going only to the E2B beta channel — `docker/metadata-action`'s default `latest=auto` does this. E2B is unaffected (both templates pin exact versions), but the standalone `docker run …:latest` recipes in `docs/development.md` now pull the new image.

**The `npm` job is not the gate; the `image` job and the GHCR tag list are.** A template pin needs only the image. If the `npm` job fails, the usual cause is trusted publishing not (or no longer) being configured on npmjs.com for `@throng/agent`, and the symptom is an authentication failure on the npm step (`npm stage publish`). Record it, carry on with step 5, and say plainly in the report that the npm package did not ship. Never retry it or work around it, and never turn on the trusted publisher's "allow npm publish" toggle to get past it.

Then check the GitHub release exists:

```bash
gh release view vX.Y.Z --json url,isPrerelease,assets --jq '{url, isPrerelease, assets: [.assets[].name]}'
```

Expect `isPrerelease` to be `true` for a prerelease (`X.Y.Z-beta.N`) and `false` otherwise, and `assets` to be `["throng-agent.tgz"]`. Then `gh release view vX.Y.Z --json body --jq .body`: it should start with the `Image:` header line, then the section you wrote in step 2, then GitHub's generated notes. If the body has the header but none of your text, the heading did not match the tag (see Gotchas). **The `release` job is not the gate for a template pin either**; the image is. If the job failed, record it, carry on, and say so in the report.

While the `NPM_TRUSTED_PUBLISHING` repo variable is unset, the `npm` job is skipped and nothing is staged: skip 4a entirely. Otherwise the npm package is now **staged, not published** — `npm view @throng/agent@X.Y.Z version` prints nothing and that is correct. Go to step 4a.

### 4a. Approve the staged package, and verify it

**The user runs this** — `npm stage approve` needs their npm login and 2FA, which is the whole point of staging. You cannot do it for them.

The `npm` job's summary prints the command with the stage id filled in. Otherwise find it:

```bash
npm stage list @throng/agent     # id, version, tag, date staged, staged by, shasum
npm stage view <stage-id>        # full detail on one entry
```

Check the `version`, the `tag` (`latest` for a stable version, `beta` for a prerelease) and that it was staged by the GitHub Actions trusted publisher, then:

```bash
npm stage approve <stage-id>
```

To throw one away instead — a bad build, or the duplicate left by re-running the workflow — `npm stage reject <stage-id>` (also 2FA, also the user's to run). npm warns that this "will permanently delete this staged publish record and tarball from the registry". It deletes the *staged* record, not a published version, so the version number should still be free afterwards — but that has not been tested here, so prefer rolling forward to a new version over relying on it.

Approval hands the tarball to npm's publish pipeline, which is **asynchronous**: `npm publish`-style output appears at once but the registry can take several minutes to serve the version (measured at ~9 minutes for `0.4.2`). A 404 right after approving is normal, not a failure. Poll until it lands:

```bash
until curl -sf -o /dev/null https://registry.npmjs.org/@throng%2Fagent/X.Y.Z; do sleep 20; done
npm view @throng/agent@X.Y.Z version   # prints X.Y.Z
npm view @throng/agent dist-tags      # latest: X.Y.Z for a stable version; beta: X.Y.Z-… for a prerelease
```

`npm view` reads through a cache and can lag the registry, so trust the `curl` first.

### 5. Move the pin (template repo)

`src/template.ts` in `col/throng-agent-e2b-template` (a sibling checkout; `git clone` it if absent) holds one constant per channel:

```ts
export const IMAGE_VERSION = '0.4.2'            // stable: throng-agent, what every project gets
export const BETA_IMAGE_VERSION = '0.5.0-beta.1' // beta: throng-agent-beta, what soaks run
```

Edit **exactly one** constant per channel confirmed in Inputs. The two must stay split: the workflow fires on any tag and builds both templates, so a shared value would ship whatever beta is testing straight to users. The pin takes a bare version (`0.5.0-beta.1`), never a `v` prefix or a `latest`.

```bash
cd <template repo checkout>
git fetch --tags origin && git status --short   # clean, on main
# edit the constant(s)
git diff                                        # exactly the intended line(s)
npm ci && npm run typecheck && npm test
git add src/template.ts
git commit -m "chore(template): pin the beta template to agent image X.Y.Z

<what the image adds>

Beta only. IMAGE_VERSION stays at <old> pending a soak."
git push origin main
git tag -a v0.N.P -m "v0.N.P — beta template to agent image X.Y.Z"
git push origin v0.N.P
```

The template repo has its own annotated `v0.x` tag line, unrelated to the agent's version. It is not monotonic: a legacy `v0.4.2` predates the beta channel and `v0.1.0` was cut after it, so it sorts below. Pick the next tag from the creation order (`git tag --sort=-creatordate | head -5`), taking the next patch after the most recent tag that is not `v0.4.2`, and confirm it is unused. The name is arbitrary; the workflow reads versions from the committed file, never from the tag. You can push tags (the tag-triggered workflow runs), but you cannot dispatch `workflow_dispatch` runs: a rebuild without a code change needs a new tag, or the user.

**Promotion** (beta soaked, stable should follow): copy the value of `BETA_IMAGE_VERSION` into `IMAGE_VERSION`, leave `BETA_IMAGE_VERSION` as it is, commit `chore(template): promote agent image X.Y.Z to stable`, push, tag. Do it only when the user says "stable" or "both" for that version.

### 6. Verify the templates built

```bash
gh run watch $(gh run list --repo col/throng-agent-e2b-template --workflow="Build E2B template" --branch v0.N.P --limit 1 --json databaseId --jq '.[0].databaseId') --repo col/throng-agent-e2b-template
```

The workflow's job summary has one row per template (name, image, result). The `throng-agent-beta` row must show the new image and `built`; the `throng-agent` row must show the new image only when promoting, and the old one otherwise. The stable template always rebuilds: on an unchanged pin that is a harmless rebuild, not a promotion.

Never paste template ids, build ids, E2B team namespaces or sandbox hosts into a report, commit, comment or log excerpt. The template repo is public and its `AGENTS.md` forbids it; the build goes through its redacting logger, and a failure's output must be quoted only after checking it for those.

The post-build check is `npm run smoke -- throng-agent-beta` (use `throng-agent` after a promotion), **run by the user**: it needs an E2B key, prints sandbox hosts, and never runs from CI. Always pass the template name: a bare `npm run smoke` checks the default template, which is not necessarily the one you just built.

### 7. Report

Tell the user what shipped, to which channel, and what remains: the smoke command above, and the soak. Include the changelog entry you wrote in step 2, verbatim, and the GitHub release URL (or that the `release` job failed). If the release went to beta only, say plainly that stable is untouched and name the promotion step. Report the `npm` job's result (staged and awaiting approval, published, skipped, or failed) separately from the image.

## First release (one-off): v0.4.1

npm's trusted publisher can only be configured for a package that already exists, so the very first version is published by hand. The package is `@throng/agent`, in the user's `throng` npm organisation; the command it installs is still `throng-agent`. `0.4.1` is stable on purpose: npm points `latest` at a package's first version, and the README says plain `npm install -g @throng/agent`.

`v0.4.0` was tagged before the package moved into the organisation: image `0.4.0` exists on GHCR, but its tarball carries the old name (`throng-agent`). It was briefly published to npm as unscoped `throng-agent@0.4.0` (with a `0.0.0-stage` version) on 2026-12-10 and unpublished 11 minutes later, so `throng-agent@0.4.0` can never be published again. Do not republish it. `@throng/agent@0.4.1` is the first version of the real package.

The unscoped name `throng-agent` matters even though nothing uses it any more: it is the command name and was the documented install name, so someone guessing `npm install -g throng-agent` must not get a stranger's package. After a full unpublish npm frees the name (after a short block; check npm's current unpublish policy). Keep it by publishing, from the user's account, a tiny placeholder `throng-agent` (a new version, not 0.4.0) whose README points at `@throng/agent`, then `npm deprecate throng-agent "Renamed: install @throng/agent"`.

1. **Tag** `v0.4.1` as in steps 1–3. With `NPM_TRUSTED_PUBLISHING` unset, CI builds and pushes image `0.4.1` and the tarball artifact, and skips the `npm` job.
2. **Download the `dist-release` artifact** from that run's `pack` job (the same tarball is attached to the GitHub release), so npm gets the byte-identical file the image was built from:
   ```bash
   gh run download <run-id> --repo col/throng-agent --name dist-release --dir /tmp/dist-release
   tar -xzOf /tmp/dist-release/throng-agent.tgz package/package.json | jq -r '.name + "@" + .version'   # must print @throng/agent@0.4.1
   ```
3. **Publish it from the user's own npm account** (the user runs this; it needs their login and 2FA, and publish rights in the `throng` organisation). `--access public` matters here: scoped packages default to restricted.
   ```bash
   npm publish /tmp/dist-release/throng-agent.tgz --access public
   ```
4. **Configure the trusted publisher** on npmjs.com, under `@throng/agent`'s settings: GitHub Actions, repository `col/throng-agent`, workflow `publish.yml`, no environment. Leave **"allow npm publish" off** — the workflow stages rather than publishes, so it does not need it, and npm discourages it because it lets anyone who can push a `v*` tag reach users with no human in the loop.
5. **Set the repo variable** `NPM_TRUSTED_PUBLISHING=true` (`gh variable set NPM_TRUSTED_PUBLISHING --body true --repo col/throng-agent`). Every later tag stages to npm automatically, for you to approve in step 4a.
6. **Check that npm honours the shipped shrinkwrap.** npm only applies a package's `npm-shrinkwrap.json` on registry installs, so this can only be proven after the first publish:
   ```bash
   P="$(mktemp -d)"
   npm install -g --prefix "$P" @throng/agent@0.4.1
   node scripts/check-installed-tree.mjs "$P/lib/node_modules/@throng/agent"   # from the repo root; must exit 0, "0 mismatched"
   ```
   It compares every installed package with the package's `npm-shrinkwrap.json`. Checking a top-level dependency's version, or `npm ls`, proves nothing: the manifest pins the top level exactly, and `npm ls` accepts any tree within range. What floats without the shrinkwrap is the transitive tree (a local-tarball install, which ignores the shrinkwrap, drifted on 32 of 142 packages when measured). If it reports mismatches, stop and tell the user: registry installs are not getting the pinned tree.

Image `0.4.1` (like `0.4.0`) is built through `throng-agent setup` and has not been soaked. Confirm the E2B channel as always; recommend beta first, then stable.

## Gotchas

| Thing | Reality |
| --- | --- |
| `npm run smoke` with no argument | Smokes the default template, not necessarily the one you built. Always name it: `npm run smoke -- throng-agent-beta`. Omitting the name after a beta-only release can silently smoke stable and prove nothing. |
| `E2B_API_KEY` | The *only* thing selecting the E2B account, silently. Before any local build or smoke, ask the user which E2B account/team the key belongs to, and proceed only once they confirm it. |
| Hand-building a template | Don't. `npm run build` (both templates) and `npm run build beta` / `npm run build stable` (one) publish over the name CI owns in the same E2B account. A stale template boots fine and runs months-old code. |
| Re-tagging a bad release | Don't. Roll forward with a new version — a moved tag makes the image and its source commit disagree permanently, and npm versions are immutable anyway (the `npm` job skips a version npm already has, so a re-run stages nothing). |
| Re-running the workflow before approving | Stages the version a **second** time. The job's guard only sees published versions: `npm stage list` has no OIDC path, so CI has no credentials to read the staging area and cannot detect its own earlier stage. Harmless — `npm stage reject` the spare and approve one. |
| A staged version looks missing | `npm view @throng/agent@X.Y.Z` printing nothing after a green workflow is expected: staged ≠ published. Use `npm stage list @throng/agent`. |
| `latest` is not an E2B channel | A stable-version tag moves the image's `latest` and `<major>.<minor>` immediately, and npm's `latest` **when you approve the staged package**, even when the release is going only to the E2B beta channel. `npm install -g @throng/agent` users get it as soon as it is approved. To hold a release back from them, tag a prerelease (`vX.Y.Z-beta.N`): it moves neither `latest`, and goes to npm's `beta` dist-tag. Or simply leave it staged. |
| Heading not exactly `## vX.Y.Z (date)` | A typo in the version, a missing `v`, or no space before `(` and the `release` job finds no section: the release gets the header line and generated notes only, no changelog text. Fix the heading by PR, then `gh release edit vX.Y.Z --notes-file <file>` with the header line and the section. |
| Entry committed after tagging | The `release` job reads `CHANGELOG.md` at the tagged commit, so a section pushed after the tag is not in the release. Don't move the tag (see re-tagging): roll forward, or put the text in with `gh release edit`. Always step 2, then step 3, nothing in between. |
| Tag message as changelog | It is one line now, the summary. The detail lives in `CHANGELOG.md`; older tags carry long messages, newer ones do not. |
| Rollback | Revert the pin to the previous version, commit, tag, push. Old images stay on GHCR, so this always works. Beta-only means stable was never at risk. |

## Red flags — stop and ask

- About to edit `IMAGE_VERSION` (stable) without the user having said "stable" or "both".
- About to tag the template repo before the GHCR image is confirmed present.
- About to tag without a `CHANGELOG.md` section for that exact version.
- About to tag a commit other than the changelog commit.
- About to write a changelog entry on a branch other than `main`.
- About to `npm publish` by hand, other than step 3 of the one-off first release. (`npm stage approve` in step 4a is the normal path and is the user's to run, not yours.)
- About to turn on the trusted publisher's "allow npm publish" toggle, or otherwise route around the approval step.
- About to bump a version in any `package.json` as part of a release.
- About to print a template id, build id, E2B team namespace or sandbox host, or to bypass the redacting logger.
- Working tree dirty, branch is not `main`, or CI is not green on the commit pre-flight checked. (The CI run that step 2's push starts is on the changelog commit; it is not what pre-flight checks, and you need not wait for it before tagging.)
