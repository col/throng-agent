# TX-307 B: Codex verification: boot test, wrapper bumps, beta template, release and soak (design)

> Copied verbatim from `col/throngx` `docs/superpowers/specs/2026-12-29-tx-307b-codex-verification.md`. Spec A, this repo: `2026-12-29-tx-307a-codex-adapter-parity-design.md`.

**Status:** approved 2026-12-29 (scope narrowed to code and publishing; the user runs the soak) · **Repos:** `throng-agent`, `throng-agent-e2b-template`, Throng (ThrongX project) · **Parent:** [TX-307 audit](2026-12-29-tx-307-codex-feature-parity-audit.md) · **Depends on:** [spec A](2026-12-29-tx-307a-codex-adapter-parity.md) (merged, throng-agent PR #24). The Codex soak additionally needs [spec D1](2026-12-29-tx-307d1-throngx-emits-v2-agent-block.md) deployed · **Brainstormed:** 2026-12-29

## 1. Intent

Prove that a Codex task boots and completes a real Throng workflow, once in CI
and once for real, and ship the image that makes it possible to a beta channel
so the proof happens without touching what every other project runs. Today
nothing proves Codex at all: the only boot test is Claude's, the image CI checks
`/healthz`, the template smoke test never initialises an agent, and the last
wrapper upgrade was verified against fakes.

The user wants the agent to do the code and the publishing and will run the
verification themselves. B therefore ends when the pre-release image is
published, the beta template is rebuilt on it, and the release skill describes
the new chain. The soak itself (ThrongX project, Codex per-task override, the
OpenAI key, the template switch) is the user's; the handover (§5.7) says what
they need to know.

## 2. Goals, non-goals, anti-goals

**Goals**

- A Codex boot integration test in throng-agent, driven through the real
  registry and the real Codex adapter.
- a2a-claude 1.1.0 → 1.4.0 and a2a-codex 2.1.0 → 2.3.0, with the one known
  behaviour change (core's loopback host guard) neutralised in both adapters.
- Image CI fails when either engine's native binary is missing.
- `throng-agent-e2b-template` regains a beta channel: a second template,
  `throng-agent-beta`, with its own image pin.
- A pre-release image published, the beta template rebuilt on it, and the
  throng-agent release skill rewritten for the new template repo.
- A handover that tells the user exactly what to run and where the results
  land for spec F.

**Non-goals**

- Promoting the stable template. That is the normal release flow after the
  soak passes.
- Any adapter behaviour beyond spec A and the host-guard setting. If the soak
  finds an adapter bug, it is fixed on its own PR against A's code, not folded
  into B.
- Timeline rendering fixes (spec F); the throngx manifest change (spec D1, split
  out of D on 2026-12-29 because the soak cannot start without it); the soak
  itself and anything requiring project settings, the OpenAI key or starting
  tasks.

**Anti-goals**

- Soaking on the single stable template. The point of the beta channel is that
  a pre-release never reaches projects that did not opt in.
- A tag cut from anything but a green, up-to-date `main`.

## 3. Constraints

- **Engines do not move.** a2a-claude 1.4.0 pins the same `@anthropic-ai/claude-agent-sdk@0.3.337`; a2a-codex 2.3.0 pins the same `@openai/codex-sdk@^0.174.0`. Both move `@a2a-wrapper/core` to 3.5.0.
- **Core 3.3.0's host guard** (`packages/core/src/server/host-guard.ts`): a request whose socket local address is loopback and whose `Host` is a DNS name not in `{localhost, machine name, advertiseHost, allowedHosts}` gets 403. `allowedHosts: ["*"]` disables the check. Under E2B the A2A port is reached through a forwarder inside the sandbox, so loopback arrival with `Host: 3030-<id>.e2b.dev` is plausible, and `ADVERTISE_HOST` never reaches the process (E2B scrubs env). Both wrappers' `ServerConfig` declare `allowedHosts?: string[]`.
- **New in the wrappers, unused by Throng:** `workspace` block (instructions and skills from folders or Git), `features.runOptions` (default off), `agentCard.extensions`. `memory` is deprecated; throng-agent never set it.
- **a2a-codex passes `developerInstructions` to the Codex CLI as a command-line argument**, so Linux caps it at 128 KiB per argument. Throng prompts are a few KiB.
- **Release mechanics** (`.claude/skills/release/SKILL.md`, `publish.yml`): an annotated `v*` tag on throng-agent builds the tarball, pushes `ghcr.io/col/throng-agent:X.Y.Z` and publishes `@throng/agent@X.Y.Z` (npm dist-tag `beta` when the version has a `-`). The version lives only in the tag. Latest tag: `v0.4.2`. **The npm job is already failing**: on the `v0.4.2` run `pack` and `image` succeeded and `npm` failed on authentication (trusted publishing is not configured on npmjs.com; `@throng/agent` stops at 0.4.1 there). The agent cannot fix npmjs.com configuration.
- **Template repo** (`col/throng-agent-e2b-template`): one template `throng-agent`, `IMAGE_VERSION = '0.4.2'` in `src/template.ts`, `npm run build` publishes it, `build-templates.yml` runs on any tag push with `E2B_API_KEY` from repository secrets. The repo has no tags yet. `npm run smoke -- <name>` smokes a named template. The README's "What's in the sandbox" table and `AGENTS.md` describe a single template.
- **Throng:** the ThrongX project (`id_prefix TX`) has every repo attached (throng-agent and the template repo included), runs on `reef/citizens-agent`. The Throng Agent project references `throng/throng-agent-beta`; four other projects reference the retired repo's `throng/throng-agent-elixir-beta`. Which E2B team the template repo's `E2B_API_KEY` secret builds into is not known from the repos; the handover reports the template *name* and the user supplies the namespace.
- **Agent GitHub permissions:** the installation token pushes branches and tags and opens, merges and closes PRs; it cannot dispatch `workflow_dispatch` runs. Tag-triggered workflows run normally on a push by the app.

## 4. Approaches considered

- **Bump the wrappers in B, or keep the pins and bump later.** Keeping the pins made a soak failure attributable only to Codex. Bumping now means one soak covers both. **Chosen: bump both** (user, 2026-12-29); risk judged low once the changelogs showed the engines stay put.
- **Beta channel: accept the single template, add a beta template, or pin by build id.** A single template puts a pre-release in front of every project on it; build-id pins are fragile because every build overwrites the name. **Chosen: add `throng-agent-beta`** (user, 2026-12-29).
- **Who drives the release chain.** The agent as far as it can; the user does what needs project settings, the OpenAI key, or starting tasks. **Chosen** (user, 2026-12-29).
- **Where the soak runs.** Throng Agent project (already on the beta template name) or ThrongX (every repo attached, real Elixir workload). **Chosen: ThrongX** (user, 2026-12-29).

## 5. Design

### 5.1 Codex boot integration test (`throng-agent`)

`throng-agent/src/integration/boot.test.ts` gains a second suite that boots a
v2 Codex manifest (spec A's `fixtures/manifest-v2-codex.json`) through
`createRegistry()` with `a2a-codex`'s `createA2AServer` mocked
(`vi.mock("a2a-codex", …)` returning a handle and capturing the config). It
asserts the lifecycle reaches `ready`, that `createA2AServer` received
`interactions.mode === "allow-all"`, `codex.developerInstructions`,
`codex.configOverrides.model_reasoning_effort`, `codex.skipGitRepoCheck`, and
that `OPENAI_API_KEY` was set from the manifest. It reuses the suite's
`homedir` mock and temp `HOME` so A's on-disk credential guard never sees a
developer's `~/.codex`, and snapshots/clears `OPENAI_API_KEY` and
`CODEX_API_KEY` around the test. The Claude suite is unchanged.

### 5.2 Wrapper bumps and the host guard

`throng-agent-claude/package.json`: `a2a-claude` `1.4.0`. `throng-agent-codex/package.json`: `a2a-codex` `2.3.0`. `npm install` to refresh the lockfile; `npm ls` clean; the release tarball check still passes with the same three externals.

Both adapters' `buildAgentConfig` add `allowedHosts: ["*"]` to the `server`
block, with the comment: the sandbox is the trust boundary, the server already
binds every interface so the guard never applied to non-loopback traffic, and
E2B forwards into the sandbox with a hostname the process cannot know. A unit
test in each `build.test.ts` pins it.

Changelog items checked and recorded in the changeset as "no action":
`workspace` (unused), `features.runOptions` (off), `agentCard.extensions`
(unused), `memory` deprecation (never set), sub-agent bridge rename (unused),
core 3.3.1 `canceled` tool state (ACP only).

### 5.3 Image CI: both engines' binaries resolve

`.github/workflows/ci.yml` "Image test" gains, after the shrinkwrap check:

```sh
docker run --rm --user 1000 img node -e '
  const { createRequire } = require("node:module");
  const r = createRequire(require("child_process").execSync("npm root -g").toString().trim() + "/@throng/agent/");
  const codex = r("@openai/codex/package.json"); const claude = r("@anthropic-ai/claude-agent-sdk/package.json");
  console.log("codex", codex.version, "claude", claude.version);
' || { echo "::error::an engine SDK is not installed in the image"; exit 1; }
```

plus a run of each engine's platform binary with `--version` through the
path the SDK resolves (the builder reads how each SDK locates its binary and
calls that; a2a-codex's own `findProgram`/`codexPathOverride` logic in 2.3.0
is the reference for Codex). A missing optional platform package fails the
build here even though `check-installed-tree.mjs` tolerates it.

### 5.4 Beta template channel (`throng-agent-e2b-template`)

`src/template.ts`:

```ts
export const TEMPLATE_NAME = 'throng-agent'
export const BETA_TEMPLATE_NAME = 'throng-agent-beta'
export const IMAGE_VERSION = '0.4.2'          // stable: what every project gets
export const BETA_IMAGE_VERSION = '0.5.0-beta.1'
export function makeTemplate(imageVersion: string = IMAGE_VERSION): TemplateClass
```

`src/build.ts` builds both (`throng-agent` from `IMAGE_VERSION`,
`throng-agent-beta` from `BETA_IMAGE_VERSION`), sequentially, each through the
redacting logger; a CLI argument `stable` or `beta` builds one. The workflow's
job summary lists both rows. `smoke.ts` keeps taking a template name.
`README.md` gains a "Channels" section (the two names, the two pins, the rule
that stable moves only by a deliberate promotion commit) and the sandbox table
notes which pin it describes. `AGENTS.md`: "Two templates… `BETA_IMAGE_VERSION`
is what soaks run; `IMAGE_VERSION` is what everyone runs."

The first beta build takes over the `throng/throng-agent-beta` name the Throng
Agent project already references. Intended, and said in the PR description.

### 5.5 Release automation, driven by the agent

Order, each step blocking on the previous one's verification:

1. **throng-agent:** A merged, this spec's throng-agent PR merged, `main` green.
   Annotated tag `v0.5.0-beta.1` summarising A's changeset and this spec's;
   push. Watch `gh run list --workflow="Publish image"`. **The gate is the
   `image` job**: verify `ghcr.io/col/throng-agent` has tag `0.5.0-beta.1`.
   The `npm` job is expected to fail until the user configures trusted
   publishing; record its failure, do not block on it, and do not retry.
2. **Template repo:** PR setting `BETA_IMAGE_VERSION = '0.5.0-beta.1'` with
   §5.4's changes; merge; annotated tag `v0.1.0`; push. Watch "Build E2B
   template"; both rows built, beta row on `0.5.0-beta.1`.
3. If a tag push is refused by permissions, stop and hand the user the exact
   `git tag` / `git push` commands; do not work around it.

Version: `0.5.0-beta.1`. The release skill's default is the next patch; a
minor is chosen because the manifest contract changes and both wrappers move a
minor. Recorded in the tag message.

### 5.6 Release skill rewrite (`throng-agent/.claude/skills/release/SKILL.md`)

Rewritten for the new template repo: two templates, two pins
(`IMAGE_VERSION`, `BETA_IMAGE_VERSION`), one workflow on any tag, the repo's
own `v0.x` tag line, `npm run smoke -- throng-agent-beta` as the post-build
check, and the promotion step (copy `BETA_IMAGE_VERSION` into `IMAGE_VERSION`,
commit "promote", tag). All paths to `throng_e2b_templates` removed. The
"settled decisions" and "first release" sections stay.

### 5.7 Handover (the user runs the soak)

The Codex adapter's "starting Codex A2A server" log line gains
`developerInstructionsChars`, so one soak log confirms the prompt is far below
the 128 KiB argument cap.

When §5.5 is done the agent posts one handover, as the final PR description
and a comment on Linear TX-307, with: the image tag published; the two template
names and which pin each carries; the npm job's state; and the user's steps,
in order: deploy spec D1 (throngx must emit the v2 block before any Codex task
can initialise against this image); configure npm trusted publishing for
`@throng/agent` if the npm job failed; set the ThrongX project's template ref
to `<team>/throng-agent-beta` for the E2B team the template repo's key builds
into; hold an OpenAI API key in org settings; run Codex tasks with a per-task
platform override, and one ordinary Claude task as the re-soak of a2a-claude
1.4.0. Where results land for spec F: the user records the soak tasks' short
ids in a comment on Linear TX-307.

### 5.8 Docs and changeset

`docs/development.md`: the image-test paragraph mentions the binary check.
Changeset: `throng-agent-claude` minor (a2a-claude 1.4.0, `allowedHosts`),
`throng-agent-codex` minor (a2a-codex 2.3.0, `allowedHosts`, prompt-length
log), with the "no action" changelog notes from §5.2.

## 6. Left to the builder

- The exact `vi.mock` shape for a2a-codex in the boot test and how the config is captured.
- How each SDK's binary path is resolved for the `--version` check (read the SDKs in `node_modules`).
- Whether `build.ts` takes the channel as `process.argv[2]` or an env var.
- The handover message's layout.

## 7. Calls made outside the conversation

`allowedHosts: ["*"]` rather than a specific hostname; version `0.5.0-beta.1`
rather than a patch; template repo first tag `v0.1.0`; `BETA_IMAGE_VERSION`
beside `IMAGE_VERSION` rather than a channel map; sequential build of both
templates; the npm job treated as non-blocking; the binary
check lives in image CI only, not in `throng-agent setup`; the agent merges its
own PRs once CI is green, because the user asked for the work to be published,
not only proposed.
