# Developing throng-agent

How the repo is laid out, how to build and test it, and how to run the prebuilt image standalone. For running throng-agent, see the [README](../README.md); for the manifest, see [manifest.md](manifest.md).

## What's in the box?

This repo mostly just provides the initialise API and a thin layer over the agent platforms, which are exposed as A2A servers by the [a2a-wrapper](https://github.com/shashikanth-gs/a2a-wrapper) project.

## Packages

| Path                    | Package                | Role |
| ----------------------- | ---------------------- | ---- |
| `packages/core`         | `@throng/agent-core`   | Shared init/manifest/control-API runtime. Owns the lifecycle state machine, the control HTTP API, git/setup bootstrap, generic manifest validation, boot orchestration, the process entrypoint, and the `throng-creds` credential helper and `gh` shim (`src/creds/*.sh`) that `throng-agent setup` installs. Not published separately: bundled into the `@throng/agent` npm package by `scripts/pack-release.mjs`. |
| `throng-agent`          | `throng-agent` (private) | The app behind the published npm package `@throng/agent` (generated and packed by `scripts/pack-release.mjs`) and the prebuilt image. Wires every engine adapter into a registry and selects one per-`initialise` via `agent.platform`, and provides the `throng-agent` CLI (`start`, `setup`). Owns the single Dockerfile; the image's `CMD` is `throng-agent`. (`/app/throng-agent/dist/index.js` in the image is a temporary legacy entrypoint for the E2B templates.) |
| `throng-agent-claude`   | `throng-agent-claude`  | Claude Code adapter **library** over the upstream [`a2a-claude`](https://github.com/shashikanth-gs/a2a-wrapper/tree/main/a2a-claude). Exports `ClaudeEngineAdapter`; consumed by the `throng-agent` app. |
| `throng-agent-codex`    | `throng-agent-codex`   | Codex adapter **library** over the upstream [`a2a-codex`](https://github.com/shashikanth-gs/a2a-wrapper/tree/main/a2a-codex). Exports `CodexEngineAdapter`; consumed by the `throng-agent` app. |

### Adding a new engine (e.g. Gemini)

1. Create a `throng-agent-gemini/` adapter **library** that depends on
   `@throng/agent-core` (pinned exact) and its A2A library.
2. Implement `EngineAdapter` in `throng-agent-gemini/src/adapter.ts`, plus an
   agent-block validator that returns the resolved payload, and export the adapter
   from the package barrel (`src/index.ts`). `validateAgent` receives an
   `AgentInput`, not the raw manifest: validate only your own
   `agent.<platform>` section from `input.section`, reject every key in
   `input.legacy` (there is no flat shape for a new engine), and take
   `input.interactions` already validated by core — hand it to the wrapper
   verbatim (the wrapper owns what a mode does to its engine) and reject the
   section settings that contradict it, so a conflict is a `400` from
   `/api/initialise` rather than a boot failure after it answered `202`.
3. Add it to the `throng-agent` app's `createRegistry()` under its platform key:

   ```ts
   return {
     claude: new ClaudeEngineAdapter(),
     codex: new CodexEngineAdapter(),
     gemini: new GeminiEngineAdapter(),
   };
   ```

4. If it brings a new third-party runtime dependency, add it to `EXTERNAL` in
   `scripts/pack-release.mjs` and `EXPECTED_DEPS` in
   `scripts/check-release-tarball.mjs`, so the release tarball declares it as a
   dependency instead of bundling it.

No core changes are required — routing is data-driven off the registry keys, and
the workspace picks up any `throng-agent*` directory automatically.

## Workspace commands

Tooling is npm workspaces + [Turborepo](https://turbo.build).

```bash
npm run build       # turbo run build across all packages
npm run typecheck   # turbo run typecheck
npm test            # turbo run test
```

Releases are described in [`CHANGELOG.md`](https://github.com/col/throng-agent/blob/main/CHANGELOG.md), one section per tag, written by the release skill (`.claude/skills/release/SKILL.md`) when the release is cut. The version lives only in the git tag.

### Installing

Every dependency comes from the public npm registry, so no token is needed:

```bash
npm ci
```

### Testing the image

CI's "Image test" step (`.github/workflows/ci.yml`) builds the Dockerfile and checks the result:
`throng-agent --version` prints the stamped version, `npm ls` finds the installed tree
complete, `scripts/check-installed-tree.mjs` compares every installed package with its shrinkwrap
entry, and `scripts/check-engine-binaries.mjs` finds and runs both engines' native binaries. The
tree check skips absent optional packages, because those are other platforms' binaries, so an image
missing this platform's Codex or Claude Code binary would pass it and only fail at the first turn.
The binary check resolves each binary the way its SDK does and runs `--version`, as `--user 1000`
like E2B. A negative check then deletes `@openai/codex-linux-x64` inside a throwaway container and
asserts the script fails and names that package as missing, so the check cannot silently
stop checking. The script's own tests run in the `build-test` job: `node --test scripts/check-engine-binaries.test.mjs` (`scripts/` is not a
workspace, so `npm test` does not run them). To try it locally after building the image:

```bash
docker run --rm --user 1000 -v "$PWD/scripts/check-engine-binaries.mjs:/tmp/c.mjs:ro" img \
  sh -c 'node /tmp/c.mjs "$(npm root -g)/@throng/agent"'
```

## Running standalone

```bash
docker run -d -p 8080:8080 -p 3030:3030 --name throng-agent ghcr.io/col/throng-agent:latest

curl -X POST localhost:8080/api/initialise -H 'content-type: application/json' -d '{
  "repos": [{"url":"https://github.com/acme/app","ref":"main","dest":"app","primary":true}],
  "github_token": "ghp_…",
  "agent": {"platform":"claude","auth":{"type":"api_key","token":"sk-…"}}
}'
```

Then confirm the credential wiring end to end:

```bash
docker exec throng-agent bash -lc 'cd ~/workspace/app && git fetch && gh auth status'
```

Plain `docker run` is **not** a faithful reproduction of production, in two ways
that have each hidden a bug already:

- It starts the container as **root**, because the image sets no `USER`. E2B does
  not honour `USER` and runs the sandbox as `uid 1000`. Add `--user 1000:1000`.
- It **inherits the image's `ENV`**. The E2B runtime inherits none of it, so a
  variable set only in the Dockerfile is present under `docker run` and absent in
  production. Strip them with a bare `-e NAME` (no `=`) for each of the three the
  image sets — `CONTROL_PORT`, `GIT_TERMINAL_PROMPT`, `LANG` — with the same name
  unset on the host, which makes Docker drop it entirely. `--env-file /dev/null`
  does *not* do this: it suppresses nothing the image itself sets.

Both together, which is what production actually looks like:

```bash
docker run -d -p 8080:8080 -p 3030:3030 --name throng-agent \
  --user 1000:1000 -e HOME=/home/node -e USER=node \
  -e PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  -e CONTROL_PORT -e GIT_TERMINAL_PROMPT -e LANG \
  ghcr.io/col/throng-agent:latest
```

(`node:24-trixie-slim` already has a `node` user at uid 1000 with `/home/node`, which
stands in for E2B's `user`/`/home/user`.)
