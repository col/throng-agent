# Publish throng-agent to npm, with a `setup` command and a simpler README

**Date:** 2026-12-09
**Task:** TA-9
**Status:** Draft — builder check done; awaiting approval
**Prerequisite (done):** PR #20 moved off the `@col` GitHub Packages fork, so every
dependency now installs from npmjs.com without a token. Released as `v0.4.0-beta.1`.

## Intent

Today the only supported way to run throng-agent is to use `ghcr.io/col/throng-agent`
as the base image of an E2B template. People who want a different base — their own
language toolchain, their company's image, a different distro — cannot, because the
agent and all the system wiring it needs live only in that Dockerfile.

The goal is that anyone can take **any Linux base image that has Node**, install
throng-agent from npm, run one setup command, and get a sandbox that works with Throng
exactly like the prebuilt image does. The prebuilt image stays as the zero-effort option.
The README gets simpler and explains both paths, including what a custom image must
provide.

## Goals

- A public npm package, `throng-agent`, containing the runtime, both engines (claude,
  codex), and a CLI:
  - `throng-agent` (and `throng-agent start`) — starts the control server, exactly what
    `node throng-agent/dist/index.js` does today.
  - `throng-agent setup` — run once, as root, at image build time. Installs the
    credential helper and `gh` shim, writes the git system config and login-shell
    profile, and **checks** prerequisites, failing with a clear message listing anything
    missing. It never installs OS packages.
  - `throng-agent --version`.
- The package is published automatically from the same `v*` tag that builds the image,
  with the same version (first release: `v0.4.0`, stable). `-beta` (any prerelease) versions go to npm dist-tag `beta`;
  others go to `latest`.
- The Docker image is built **using the published-package path** (install the packed
  tarball, run `throng-agent setup`), so the image is the living reference for the
  README's recipe and the wiring lives in one place.
- A simplified README covering: what it is, the two ways to run it, the requirements of a
  custom image, runtime configuration, and a pointer to the detailed reference.
- CI proves the "any base image" claim on every PR by installing the packed tarball on a
  non-Node base image, running setup, starting the agent and hitting `/healthz`; and CI
  builds the Dockerfile on PRs (today it is only built at tag time).

## Non-goals

- Installing OS packages (git, gh, jq, …) from `setup` (option C, rejected).
- Publishing `@throng/agent-core` or the engine adapters as separate packages (the
  four-package approach, rejected). They stay private workspace packages.
- Supporting macOS or Windows as a sandbox OS. Linux only.
- Officially supporting musl/Alpine. It may work if prerequisites are present; it is not
  tested or documented as supported.
- Changing the control API, the manifest format, or engine behaviour.
- Promoting anything to the stable E2B channel.

## Anti-goals (would make this a failure even if it technically works)

- **Breaking existing E2B templates.** Three templates in `throng_e2b_templates` hard-code
  the start command `node /app/throng-agent/dist/index.js` (`throng-agent/template.ts`,
  `throng-agent-elixir/template.ts`, and `throng-agent-node/template.ts`, which runs it as
  `/usr/local/bin/node …` on purpose because mise's Node 24 is first on `PATH` there), each
  shared by both channels, and the stable channel is still on image `0.2.0`. The new image
  **must keep that path working**. Switching templates to `throng-agent` happens only after
  both channels pin an image that has the bin — a later, separate change, which must also
  handle the bin's `#!/usr/bin/env node` resolving to mise's Node in the node template.
- **Two copies of the wiring that can drift.** The Dockerfile must not keep its own inline
  copy of what `setup` does.
- **A setup that "succeeds" on a broken image.** Missing prerequisites are a non-zero exit
  with the list of what is missing, not a warning, except where noted below as optional.
- **A README that only works under `docker run`.** Anything the runtime needs must come
  from `setup` (files) or the start command's environment — never from image `ENV`, which
  E2B's resumed runtime does not inherit (see the long comment in `throng-agent/Dockerfile`).

## Constraints

- Node `>=20` (matches every workspace package and upstream `a2a-claude`/`a2a-codex`).
- The image runs as root under `docker run` but as uid 1000 under E2B; `$HOME` is the only
  reliably writable place at runtime. `setup` runs at build time, as root.
- Absolute paths baked into existing scripts: `throng-creds.sh` defaults and `gh-shim.sh`
  default to `/usr/local/bin/throng-creds` and `/usr/local/bin/gh.real`; git invokes the
  helper by absolute path. `setup` installs to `/usr/local/bin`.
- `throng-creds.sh` needs `bash`, `curl`, `jq`, `flock`, `date`, `stat`.
- The image tag is a monotonic build counter, not library semver
  (`.claude/skills/release/SKILL.md`). The npm version follows the tag 1:1.
- npm trusted publishing can only be configured on a package that already exists
  ([npm docs](https://docs.npmjs.com/trusted-publishers)); the first publish is manual.
- `.changeset/` stays release-notes-only. Nothing runs `changeset version`/`publish`.

## Approaches

### How much `setup` does (decided: B)

| | Approach | Trade-off |
|---|---|---|
| A | Package only; README checklist for the system wiring | Least code; users hand-copy subtle credential wiring that then drifts |
| **B (picked)** | Package + `throng-agent setup`: wires and checks, never installs OS packages | Distro-agnostic; wiring is versioned with the code |
| C | Like B, but also installs git/gh/jq via apt | Easiest for users; ties them to Debian/Ubuntu |

### Package shape (decided: one package)

| | Approach | Trade-off |
|---|---|---|
| **One `throng-agent` package (picked)** | Workspace packages bundled in at build time | One name, one version, no npm org needed |
| Four `@throng/*` packages | Publish core + each engine + app | Needs the `@throng` npm org; 4× release surface; nobody needs the parts separately |

## Design

### The package (`throng-agent/`)

- `throng-agent/package.json`: drop `private`; add `bin: { "throng-agent": "./dist/cli.js" }`,
  `files`, `license: "MIT"`, `repository` (`col/throng-agent`, `directory: throng-agent`),
  `engines.node >=20`, `publishConfig.access: public`, `keywords`, `description`.
- **Bundling** *(my call on approach; mechanism left to the builder)*: the published
  package must not depend on `@throng/agent-core`, `throng-agent-claude` or
  `throng-agent-codex` from the registry (they are not published). Inline the workspace
  packages into `throng-agent/dist` at build time with a bundler (e.g. tsup/esbuild),
  keeping **every third-party dependency external** and listed in `dependencies`
  (`a2a-claude`, `a2a-codex`, `express`, and anything else the workspace code imports at
  runtime). Third-party packages must stay external: the Claude Agent SDK resolves its
  native binary relative to its own install location.
- The two shell scripts (`packages/core/src/creds/throng-creds.sh`, `gh-shim.sh`) ship in
  the package (e.g. `dist/creds/`), executable.
- The package's README on npm is the root README (copied at pack time) *(my call)*.
- `package.json` `version` stays whatever is committed; CI sets the real version from the
  tag at publish time, never committed.
- **One tarball per release** *(my call)*: a single CI job builds and packs the tarball with
  the tag's version stamped in. The image build consumes that tarball and the npm job
  publishes that same file, so the image and the npm package are byte-identical and
  `throng-agent --version` in the image reports the tag. On PRs the tarball is stamped
  `0.0.0-dev`.
- **Pinned dependency tree** *(decided by the user)*: the package ships an
  `npm-shrinkwrap.json`, so every `npm install throng-agent` — including the image's —
  gets exactly the dependency versions that were tested, the same principle as the
  Dockerfile pinning `gh`. Requirements: the shrinkwrap covers the package's full
  production tree (third-party only; no workspace packages); every package in it resolves
  to the **same version the repo's `package-lock.json` resolves** for the same dependency,
  so what CI tests is what ships; and a CI check fails if the two disagree (e.g. after a
  dependency bump that did not regenerate it). How it is generated (at pack time from the
  lockfile, or committed and checked) is the builder's call.

### The CLI (`dist/cli.js`)

- No argument or `start`: start the control server (same as today's `index.js`).
- `setup`: see below. Options: none required. *(Builder may add `--check` — verify only, no
  writes — if cheap; not required.)*
- `--version` / `-v`: print the package version. `--help`: short usage.
- Unknown command: usage on stderr, exit 2.
- `throng-agent/dist/index.js` keeps working as an entrypoint (anti-goal above).

### `throng-agent setup`

Runs at image build time. Idempotent: re-running (e.g. after upgrading the package) is
safe and converges to the same state.

1. **Must be root.** Otherwise exit 1: "throng-agent setup must run as root (it writes
   /usr/local/bin, /etc/gitconfig and /etc/profile.d). Run it with sudo or in a Dockerfile
   RUN step."
2. **Check prerequisites**, collecting all failures before exiting:
   - Required on `PATH`: `git`, `bash`, `curl`, `jq`, `flock`.
   - Required: the real GitHub CLI. If `/usr/local/bin/gh.real` exists and is executable,
     use it. Otherwise find a `gh` on `PATH` that is not our shim and symlink
     `/usr/local/bin/gh.real` to it. If neither, it is missing.
   - Optional, warn only: `mise` (setup commands commonly use it; the prebuilt image ships it).
   - Any required item missing: print each missing item with a one-line install hint, exit 1,
     write nothing.
3. **Install** `throng-creds` → `/usr/local/bin/throng-creds` and the shim →
   `/usr/local/bin/gh`, mode 0755, from the package's own copies.
4. **Git system config** (`git config --system`), exactly what the Dockerfile sets today:
   - `credential.helper '/usr/local/bin/throng-creds git'`
   - `credential.useHttpPath true`
   - `url."https://github.com/".insteadOf git@github.com:`
5. **Login shells:** write `/etc/profile.d/throng.sh` containing `export GIT_TERMINAL_PROMPT=0`.
6. **Smoke check**, same as the Dockerfile today: `throng-creds git store </dev/null` exits 0
   and `gh --version` succeeds; then remove `$HOME/.throng` so the image ships unconfigured.
7. Print a short summary of what was installed and the start command to use.

### The Docker image

- The image is built from the release tarball (see "One tarball per release"), not by
  building the workspace inside the Dockerfile. *(Builder decides whether the Dockerfile
  COPYs a pre-built tarball from the build context or keeps a build stage that produces
  it; either way the npm job and the image must ship the same tarball.)*
- Runtime stage: keep the base image, the apt packages, `mise`, and the pinned `gh`
  download to `/usr/local/bin/gh.real` (these are the image's prerequisites). Replace the
  inline credential/git/profile `RUN` with: install the tarball globally, then
  `throng-agent setup`.
- **Keep `node /app/throng-agent/dist/index.js` working** (anti-goal). How is the builder's
  call (e.g. a one-line compat entrypoint at that path that starts the globally installed
  package); it must be documented in the Dockerfile as temporary until both template
  channels use `throng-agent`.
- `CMD ["throng-agent"]`. The image's `ENV`s stay (they are `docker run` conveniences).
- The long explanatory comments in the Dockerfile about *why* the wiring exists move to
  the `setup` source, next to the code they explain; the Dockerfile keeps a pointer.

### Publishing

- Add an npm publish job to `.github/workflows/publish.yml` (same `v*` trigger; npm allows
  one trusted-publisher workflow file per package). Node 24 / npm ≥ 11.5 for OIDC;
  `permissions: id-token: write, contents: read`.
- Steps: publish the release tarball with `npm publish <tarball> --access public
  --provenance --tag <beta|latest>`, where the dist-tag is `beta` if the version contains
  `-`, else `latest`.
- Job order: pack the tarball once (uploaded as a workflow artifact) → image job and npm
  job both consume it. The npm job skips (succeeds) if that exact version is already on
  the registry.
- **Gate** *(my call)*: the npm job runs only when the repository variable
  `NPM_TRUSTED_PUBLISHING` is `true`. Until the trusted publisher exists, a tag builds the
  image and the tarball artifact and skips npm cleanly instead of failing on auth.

### First release: `v0.4.0` (decided by the user)

The first npm version is a **stable** `0.4.0`, published together with image `0.4.0`, so
npm's `latest` starts on a stable release (npm points `latest` at a package's first
version). Consequences:

- The README uses plain `npm install -g throng-agent` — no `@beta`.
- Sequence: merge this work → tag `v0.4.0` → CI builds image `0.4.0` and the tarball
  artifact (npm job skipped by the gate) → the user downloads that artifact and runs
  `npm publish throng-agent-0.4.0.tgz --access public` with their npm account (so npm gets
  the byte-identical file the image was built from) → the user configures the trusted
  publisher on npmjs.com (repo `col/throng-agent`, workflow `publish.yml`, no environment)
  and sets `NPM_TRUSTED_PUBLISHING=true`. Every later tag publishes automatically.
- Image `0.4.0` is the first image built through `throng-agent setup`, so it has not been
  soaked. Which E2B channel it goes to is confirmed at release time, as the release skill
  always does; the default recommendation is beta first, then stable.
- The builder writes this sequence into the release skill as the one-off first-release
  procedure.

### CI additions (`ci.yml`, on PRs)

1. **Package smoke test on a non-Node base**: pack the tarball; in a container from
   `ubuntu:24.04` *(my call — deliberately not the Node image)*, install Node 20+ and the
   prerequisites, `npm install -g` the tarball, run `throng-agent setup`, start
   `throng-agent` in the background, and `curl -f localhost:8080/healthz`.
2. **Setup refuses a bare image**: in the same kind of container without `jq`/`gh`,
   `throng-agent setup` exits non-zero and names what is missing.
3. **Image build** (no push): `docker build -f throng-agent/Dockerfile .`, then
   `docker run --rm <img> node /app/throng-agent/dist/index.js --version`-style check
   that the legacy path still resolves, and `throng-agent --version`.

### README

Rewritten for someone deciding how to run throng-agent, not for someone developing it.
Target: short enough to read top to bottom.

1. **What it is** — two or three sentences (A2A over Claude Code / Codex, configured at
   runtime via `POST /api/initialise`, designed for ephemeral sandboxes like E2B).
2. **Option 1: the prebuilt image** — `ghcr.io/col/throng-agent:<version>` as an E2B
   template base, with a minimal `Template().fromImage(...).setStartCmd(...)` example.
3. **Option 2: build your own image** — a minimal Dockerfile on a non-Node base, then the
   E2B template using it. Example:
   ```dockerfile
   FROM ubuntu:24.04
   RUN apt-get update && apt-get install -y git curl jq ca-certificates gh nodejs npm
   RUN npm install -g throng-agent && throng-agent setup
   CMD ["throng-agent"]
   ```
   (Builder verifies the exact package list works on the chosen base — the CI smoke test
   is the proof — and notes that Ubuntu's `nodejs` must be ≥ 20 or Node must come from
   NodeSource/nvm/mise.)
4. **Requirements for a custom image** — table: Node ≥ 20; git, bash, curl, jq, flock;
   GitHub CLI; optional mise; writable `$HOME`; Linux (glibc). Then "what `setup` does"
   in five bullets, and what it does not do (install packages, set env, start anything).
5. **Running it** — start command, env vars (`CONTROL_PORT` default 8080, `WORKSPACE_DIR`,
   `ADVERTISE_PROTOCOL`, `LANG=C.UTF-8` recommended), and the E2B caveat that runtime env
   must come from the start command / `setEnvs`, not image `ENV`.
6. **Configuring a task** — the four endpoints (`GET /healthz`, `GET /api/status`,
   `POST /api/initialise`, `POST /api/prepare`), one short manifest example, and a link to
   the full reference.
7. **Developing** — workspace commands and a link to `docs/development.md`.

Moves out of the README, content preserved, into:
- `docs/manifest.md` — the full manifest reference: `agent.auth`, `thinking`/`effort`,
  `output_format`, `credentials`/`github_token`/`user_identity`, `mcp_servers`/`proxy`,
  and preparing a workspace (project snapshots).
- `docs/development.md` — packages table, adding an engine, workspace commands,
  running standalone under `docker run` (including the uid/ENV fidelity notes).

Add a root `LICENSE` (MIT).

### Release skill

Update `.claude/skills/release/SKILL.md`: drop the "No npm publish" settled decision;
document that a `v*` tag now publishes both the image and the npm package with the same
version and dist-tag rule; add a verify step (`npm view throng-agent@X.Y.Z version` and
`npm view throng-agent dist-tags`); add the one-off first-publish and trusted-publisher
steps.

## Testing

- Unit tests for the CLI and `setup` (Vitest, matching the repo): root check, prerequisite
  detection (all present / each missing / gh resolved via `gh.real` vs `PATH` / shim on
  `PATH` not mistaken for the real gh), idempotence, nothing written when a prerequisite is
  missing. The filesystem root and `PATH` must be injectable so tests never touch the real
  `/usr/local/bin` or `/etc` *(mechanism left to the builder)*.
- The CI jobs above are the end-to-end proof.

## Left to the builder

Bundler choice and config; CLI argument parsing (no new dependency needed for three
commands); how the legacy `index.js` path is preserved; exact README wording and example
versions; job layout within the workflows.
