# Publish the npm package as `@throng/agent`

**Date:** 2026-12-10 · **Task:** TA-9 · **Status:** Approved 2026-12-10

## Intent
The user owns the npm organisation `throng` and wants the package published inside it,
as `@throng/agent`, rather than as the unscoped `throng-agent`. Nothing has been
published to npm yet, so this is the moment to change it.

## Decisions (user)
- Package name: `@throng/agent`.
- `@throng/agent-core` stays non-private (the user is fine with it being public, e.g. for
  people building their own engine). Publishing it is **not** part of this change.
- First npm release becomes **v0.4.1** (the v0.4.0 tarball has the old name baked in and is
  not republished; image `0.4.0` stays on GHCR, harmless). Correction after review: the v0.4.0
  tarball *was* briefly published as unscoped `throng-agent@0.4.0` and unpublished; see the release skill.

## Approaches
| | Approach | Trade-off |
|---|---|---|
| **Picked** | Rename the *published* package only (generated manifest); keep the command `throng-agent`, the image name `ghcr.io/col/throng-agent`, the fixed tarball filename `dist-release/throng-agent.tgz`, and the private workspace package `throng-agent/package.json` as they are | Smallest change; nothing user-facing changes except the install line |
| | Also rename the workspace package and directories | Churn across the monorepo for no user-visible gain |

## Changes
- `scripts/pack-release.mjs`: generated manifest `name: "@throng/agent"`; `bin` stays `throng-agent`.
- `scripts/check-release-tarball.mjs`: expect `@throng/agent`.
- `.github/workflows/publish.yml`: `npm view "@throng/agent@$V"`; messages.
- `throng-agent/Dockerfile`: install dir `$(npm root -g)/@throng/agent`; bin symlink and the
  legacy `/app/throng-agent/dist/index.js` import point there.
- `.github/workflows/ci.yml`: same install-dir paths in the image test.
- `README.md`: `npm install -g @throng/agent && throng-agent setup`; `scripts/check-docs.mjs`
  `INSTALL_REGISTRY` to match.
- `scripts/check-installed-tree.mjs`, `pack-release.mjs`, Dockerfile, test Dockerfile comments:
  name references.
- `.claude/skills/release/SKILL.md`: package name everywhere; the one-off first release is now
  **v0.4.1** (note that v0.4.0 exists as an image only); trusted publisher configured on
  `@throng/agent`; post-publish tree check path `$P/lib/node_modules/@throng/agent`.
- Throng task TA-10's prompt: update `throng-agent@X.Y.Z` → `@throng/agent@X.Y.Z`.
- Scoped packages are private by default: publish already passes `--access public` and the
  manifest has `publishConfig.access: public` — keep both.

## Verification
`npm run build && npm test`, `npm run check:docs`, `npm run pack:release && npm run check:release`
(tarball manifest name `@throng/agent`), a local install from the tarball shows the
`throng-agent` command, and PR CI green (image test exercises the new install dir and legacy path).

## Release (after merge)
Tag `v0.4.1` → image `0.4.1` + tarball → user publishes it as `@throng/agent@0.4.1`, configures
the trusted publisher on `@throng/agent`, sets `NPM_TRUSTED_PUBLISHING=true` → shrinkwrap check.
E2B channel confirmed then.
