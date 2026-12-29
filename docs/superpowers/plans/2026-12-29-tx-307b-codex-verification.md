# TX-307 B: Codex verification and publishing — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove a Codex boot in CI, move both wrappers to their current releases without breaking E2B traffic, make the image CI fail on a missing engine binary, restore a beta template channel, and publish a pre-release image plus a beta template built on it, ending with a handover the user runs the soak from.

**Architecture:** Tasks 1–6 are throng-agent code on this branch (boot test, bumps with `server.allowedHosts: ["*"]`, image CI binary check, a prompt-length log field, the release skill rewrite, docs and changeset), merged once green. Task 7 is a PR in `throng-agent-e2b-template` adding `throng-agent-beta` with its own image pin. Tasks 8–9 drive the release: tag `v0.5.0-beta.1` here, verify the image, bump the beta pin and tag the template repo, verify the build, then post the handover. The agent merges its own PRs when CI is green: the user asked for the work to be published.

**Tech Stack:** TypeScript (ESM, tsc), vitest 4, npm workspaces + Turborepo + Changesets, GitHub Actions, `gh`, E2B template SDK (`e2b` npm package) in the template repo.

**Spec:** `docs/superpowers/specs/2026-12-29-tx-307b-codex-verification-design.md` (this repo) · depends on spec A (merged, PR #24) · the Codex soak additionally needs throngx spec D1 deployed (user's step).

## Global Constraints

- Wrapper versions, exactly: `a2a-claude` `1.4.0`, `a2a-codex` `2.3.0`. No other dependency moves except what `npm install` pulls for those two.
- `server.allowedHosts: ["*"]` in both adapters; `hostname`, `port`, `advertiseHost`, `advertiseProtocol` unchanged.
- Release versions, exactly: throng-agent tag `v0.5.0-beta.1` (annotated); template repo tag `v0.1.0` (annotated); template constants `IMAGE_VERSION = '0.4.2'` (unchanged, stable) and `BETA_IMAGE_VERSION = '0.5.0-beta.1'`; template names `throng-agent` and `throng-agent-beta`.
- The release gate is the `image` job of "Publish image". The `npm` job is expected to fail (trusted publishing not configured on npmjs.com); record it, never retry or work around it.
- A tag is cut only from a green, up-to-date `main` with no modified tracked files (release skill pre-flight).
- If a tag push is refused by permissions: stop, report, hand the user the exact commands. Do not seek another route.
- Never print template ids, build ids, E2B team namespaces or sandbox hosts (template repo `AGENTS.md`); the template repo's redacting logger stays in the build path.
- Commits: `feat(TX-307b): …`, `test(TX-307b): …`, `ci(TX-307b): …`, `docs(TX-307b): …`, `chore(TX-307b): …`. Push after each task.
- Commands from the repo root: `npm ci`, `npm run build`, `npm run typecheck`, `npm test`; release check `npm run pack:release && node scripts/check-release-tarball.mjs dist-release/throng-agent.tgz` (confirm script names in `package.json`).

## Review Focus

1. **E2B-forwarded A2A requests after the bump.** A loopback request with `Host: 3030-<id>.e2b.dev` must not get 403. Pinned by the `allowedHosts` tests in Task 2; the live confirmation is the user's soak.
2. **The Codex boot test must not read a developer's `~/.codex`.** Pinned in Task 1 by running under the suite's temp `HOME` with the `homedir` mock, and asserting the boot reaches `ready` even when a `~/.codex/auth.json` exists in the real home (the mock makes it unreachable).
3. **A missing optional platform package must fail image CI**, not pass as it does today through `check-installed-tree.mjs`. Task 3 adds a negative check: temporarily delete the Codex platform package inside a throwaway container and assert the step fails.
4. **Both templates build from the same recipe but different pins.** Task 7's unit test asserts `makeTemplate('X')` embeds `ghcr.io/col/throng-agent:X` and that the two constants differ only where intended.
5. **A pre-release tag must publish only a prerelease image tag** (`0.5.0-beta.1`, no `latest`, no `0.5`). Task 8 asserts the GHCR tag list.

---

### Task 1: Codex boot integration test

**Files:**
- Modify: `throng-agent/src/integration/boot.test.ts`

**Interfaces:**
- Consumes: `createRegistry()`; `fixtures/manifest-v2-codex.json` (spec A); `TaskRun`, `BootDeps` from `@throng/agent-core`.
- Produces: nothing new; a second `describe` in the same file.

- [ ] **Step 1: Write the failing test**

Add, under the existing `vi.mock("node:os", …)`:

```ts
const codexCreate = vi.fn(async (config: unknown) => { captured.codex = config; return { shutdown: async () => {} }; });
vi.mock("a2a-codex", async (importOriginal) => ({ ...(await importOriginal<typeof import("a2a-codex")>()), createA2AServer: codexCreate }));
```

and a suite:

```ts
describe("throng-agent boot routing (codex)", () => {
  const CODEX_VARS = ["OPENAI_API_KEY", "CODEX_API_KEY"];
  // snapshot/clear CODEX_VARS and set HOME to a fresh temp dir in beforeAll; restore in afterAll (mirror the claude suite)
  it("routes agent.platform=codex through the codex adapter to ready and hands a2a-codex the allow-all config", async () => {
    const fixture = JSON.parse(readFileSync(new URL("../../fixtures/manifest-v2-codex.json", import.meta.url), "utf8"));
    const tr = new TaskRun(fakeDeps(), createRegistry());
    expect(await tr.initialise(fixture)).toEqual({ ok: true, status: "booting" });
    await settle();
    expect(tr.lifecycle.status().state).toBe("ready");
    expect(codexCreate).toHaveBeenCalledOnce();
    const cfg = captured.codex as any;
    expect(cfg.interactions).toEqual({ mode: "allow-all" });
    expect(cfg.codex.developerInstructions).toBe("You are working on …");
    expect(cfg.codex.configOverrides).toEqual({ model_reasoning_effort: "medium" });
    expect(cfg.codex.skipGitRepoCheck).toBe(true);
    expect(cfg.codex.webSearchMode).toBe("live");
    expect(process.env.OPENAI_API_KEY).toBe("REDACTED");
  });
  it("still reaches ready when the real home holds a ~/.codex/auth.json (the suite's HOME is a temp dir)", async () => {
    // write <tmpdir-outside-HOME>/.codex/auth.json, assert it is not what homedir() returns, boot, expect ready
  });
});
```

Note: `fakeDeps()` carries no `downloadAttachments`; the fixture has one attachment, so add `downloadAttachments: vi.fn(async () => {})` to `fakeDeps()` (it is an optional-looking but required `BootDeps` member; the claude suite only passed because its manifest had no attachments).

- [ ] **Step 2: Run to verify it fails**

Run: `npm test -w throng-agent -- src/integration/boot.test.ts`
Expected: FAIL (mock not wired / `captured` undefined).

- [ ] **Step 3: Implement** the mock plumbing (`const captured: { codex?: unknown } = {}` hoisted above the mock) and the `fakeDeps` addition.

- [ ] **Step 4: Run to verify it passes**

Run: `npm test -w throng-agent -- src/integration/boot.test.ts`
Expected: PASS, both suites.

- [ ] **Step 5: Commit and push**

```bash
git add throng-agent/src/integration/boot.test.ts
git commit -m "test(TX-307b): boot a v2 codex manifest through the registry to ready"
git push -u origin throng/TX-307b
```

---

### Task 2: Wrapper bumps and `allowedHosts`

**Files:**
- Modify: `throng-agent-claude/package.json`, `throng-agent-codex/package.json`, `package-lock.json`, `throng-agent-claude/src/config/build.ts`, `throng-agent-codex/src/config/build.ts`
- Test: `throng-agent-claude/src/config/build.test.ts`, `throng-agent-codex/src/config/build.test.ts`

- [ ] **Step 1: Write the failing tests** (one in each `build.test.ts`)

```ts
// Core 3.3.0 refuses a loopback request whose Host it does not know. E2B
// forwards into the sandbox with a hostname the process never learns, so the
// guard is switched off; the sandbox is the trust boundary and the server
// already binds every interface.
it("disables the wrapper's loopback Host guard", () => {
  const cfg = buildAgentConfig(manifest(/* minimal */), "/work/app");
  expect(cfg.server.allowedHosts).toEqual(["*"]);
  expect(cfg.server.hostname).toBe("0.0.0.0");
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w throng-agent-claude -- src/config/build.test.ts && npm test -w throng-agent-codex -- src/config/build.test.ts`
Expected: FAIL (`allowedHosts` undefined).

- [ ] **Step 3: Bump and implement**

```bash
npm install a2a-claude@1.4.0 -w throng-agent-claude --save-exact
npm install a2a-codex@2.3.0 -w throng-agent-codex --save-exact
```

Add `allowedHosts: ["*"]` to the `server` object in both `build.ts`, with the comment from Step 1.

- [ ] **Step 4: Verify the workspace and the release tarball**

Run: `npm ci && npm run build && npm run typecheck && npm test && npm run pack:release && node scripts/check-release-tarball.mjs dist-release/throng-agent.tgz`
Expected: all green; `npm ls a2a-claude a2a-codex` shows 1.4.0 and 2.3.0; the tarball's dependencies are still exactly `a2a-claude`, `a2a-codex`, `express`.

- [ ] **Step 5: Commit and push**

```bash
git add throng-agent-claude throng-agent-codex package-lock.json
git commit -m "feat(TX-307b): a2a-claude 1.4.0, a2a-codex 2.3.0; disable the loopback Host guard for E2B"
git push
```

---

### Task 3: Image CI asserts both engine binaries

**Files:**
- Modify: `.github/workflows/ci.yml` ("Image test" step)
- Create: `scripts/check-engine-binaries.mjs`

**Interfaces:**
- Produces: `node scripts/check-engine-binaries.mjs <package-dir>` exits 0 and prints `codex <version> <path>` and `claude <version> <path>` when both engine binaries resolve and answer `--version`; exits 1 naming the missing one otherwise.

- [ ] **Step 1: Write the script's contract as a test** in `scripts/check-engine-binaries.test.mjs` (plain `node:test`), run against the repo's own `node_modules` tree: it resolves both binaries from a given package dir and reports them; given a dir with no `node_modules` it exits 1 naming `codex` first.

- [ ] **Step 2: Run to verify it fails**

Run: `node --test scripts/check-engine-binaries.test.mjs`
Expected: FAIL (script missing).

- [ ] **Step 3: Implement the script.** Resolve from `<package-dir>` with `createRequire`: for Codex, `@openai/codex` → its platform package (`@openai/codex-<platform>-<arch>`) → the `codex` binary under `vendor/`; read how `@openai/codex-sdk` resolves it in `node_modules/@openai/codex-sdk/dist` and mirror that. For Claude, `@anthropic-ai/claude-agent-sdk` is nested under `a2a-claude/node_modules`, its `exports` blocks `./package.json`, and the binary lives in its platform package: resolve the SDK's entry via `createRequire(join(dir, "node_modules/a2a-claude/"))` and read its own binary-resolution code. Spawn each with `--version` (timeout 30 s) and print.

- [ ] **Step 4: Wire CI.** In "Image test", after the shrinkwrap check:

```sh
docker run --rm --user 1000 -v "$PWD/scripts/check-engine-binaries.mjs:/tmp/check-engine-binaries.mjs:ro" img \
  sh -c 'node /tmp/check-engine-binaries.mjs "$(npm root -g)/@throng/agent"' \
  || { echo "::error::an engine binary is missing from the image"; exit 1; }
# Negative check: a missing platform package must fail, not pass.
docker run --rm -v "$PWD/scripts/check-engine-binaries.mjs:/tmp/c.mjs:ro" img sh -c '
  rm -rf "$(npm root -g)/@throng/agent/node_modules/@openai/codex-linux-x64" &&
  if node /tmp/c.mjs "$(npm root -g)/@throng/agent"; then exit 1; else exit 0; fi' \
  || { echo "::error::the binary check passed with the codex platform package deleted"; exit 1; }
```

- [ ] **Step 5: Verify locally** with Docker if available (`docker build -f throng-agent/Dockerfile -t img .` after `npm run pack:release`), else rely on CI; `node --test scripts/check-engine-binaries.test.mjs` passes.

- [ ] **Step 6: Commit and push**

```bash
git add scripts/check-engine-binaries.mjs scripts/check-engine-binaries.test.mjs .github/workflows/ci.yml
git commit -m "ci(TX-307b): fail the image build when an engine binary is missing"
git push
```

---

### Task 4: Prompt-length log field

**Files:**
- Modify: `throng-agent-codex/src/adapter.ts`
- Test: `throng-agent-codex/src/adapter.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
it("logs the developer instructions length, never the text", async () => {
  // spy on log.info; createA2AServer mocked; config with developerInstructions "abc"
  expect(infoSpy).toHaveBeenCalledWith("starting Codex A2A server", expect.objectContaining({ developerInstructionsChars: 3 }));
  expect(JSON.stringify(infoSpy.mock.calls)).not.toContain("abc");
});
```

- [ ] **Step 2: Run to verify it fails.** `npm test -w throng-agent-codex -- src/adapter.test.ts` → FAIL.
- [ ] **Step 3: Implement:** `developerInstructionsChars: config.codex?.developerInstructions?.length ?? 0` in the existing log call.
- [ ] **Step 4: Run to verify it passes.**
- [ ] **Step 5: Commit and push:** `feat(TX-307b): log the codex developer-instructions length`

---

### Task 5: Release skill rewrite

**Files:**
- Modify: `.claude/skills/release/SKILL.md`

- [ ] **Step 1: Rewrite** for the new template repo: table row for `throng-agent-e2b-template` (one workflow "Build E2B template" on any tag; two templates `throng-agent` / `throng-agent-beta` from `IMAGE_VERSION` / `BETA_IMAGE_VERSION` in `src/template.ts`); Inputs keep version + channel; Step 4 edits exactly one constant per channel; Step 5 reads the two job-summary rows; promotion = copy `BETA_IMAGE_VERSION` into `IMAGE_VERSION`, commit "promote", tag; post-build check `npm run smoke -- throng-agent-beta` (user-run, needs an E2B key); the npm job is non-blocking until trusted publishing is configured, with the exact symptom (auth failure on `npm publish`); the gate is the `image` job and the GHCR tag list. Remove every `throng_e2b_templates` path and the four-template language. Keep "Settled decisions" and "First release".
- [ ] **Step 2: Verify** `grep -c throng_e2b_templates .claude/skills/release/SKILL.md` prints 0.
- [ ] **Step 3: Commit and push:** `docs(TX-307b): release skill for throng-agent-e2b-template's beta and stable pins`

---

### Task 6: Docs, changeset, merge

**Files:**
- Modify: `docs/development.md` (image-test paragraph mentions the engine binary check), `README.md` only if it states wrapper versions
- Create: `.changeset/tx-307b-wrapper-bumps.md`

- [ ] **Step 1: Changeset**

```md
---
"throng-agent-claude": minor
"throng-agent-codex": minor
---
```

Body: a2a-claude 1.4.0 and a2a-codex 2.3.0 (engines unchanged: same Claude Agent SDK and Codex SDK pins); `server.allowedHosts: ["*"]` and why; the Codex prompt-length log field; "no action" notes: `workspace` block unused, `features.runOptions` off, `agentCard.extensions` unused, `memory` deprecated and never set, sub-agent bridge rename unused, core 3.3.1 `canceled` tool state ACP-only.

- [ ] **Step 2: Whole-branch verification:** `npm ci && npm run build && npm run typecheck && npm test && npm run pack:release && node scripts/check-release-tarball.mjs dist-release/throng-agent.tgz` green.
- [ ] **Step 3: Commit, push, open the PR** (title "TX-307 B: Codex boot test, wrapper bumps, image binary check, release skill"), wait for CI green (`gh pr checks --watch`), **merge** (`gh pr merge --merge --delete-branch`). The user has asked for the work to be published.

---

### Task 7: Beta template channel (`throng-agent-e2b-template`)

**Files (in `/home/user/workspace/throng-agent-e2b-template`, branch `throng/TX-307b-beta-channel`):**
- Modify: `src/template.ts`, `src/build.ts`, `src/smoke.ts` (only if it imports a renamed constant), `.github/workflows/build-templates.yml`, `README.md`, `AGENTS.md`
- Create: `src/template.test.ts`

**Interfaces:**
- Produces, in `src/template.ts`:

```ts
export const TEMPLATE_NAME = 'throng-agent'
export const BETA_TEMPLATE_NAME = 'throng-agent-beta'
export const IMAGE_VERSION = '0.4.2'
export const BETA_IMAGE_VERSION = '0.5.0-beta.1'
export const CHANNELS = { stable: { name: TEMPLATE_NAME, imageVersion: IMAGE_VERSION }, beta: { name: BETA_TEMPLATE_NAME, imageVersion: BETA_IMAGE_VERSION } } as const
export type Channel = keyof typeof CHANNELS
export function makeTemplate(imageVersion: string = IMAGE_VERSION): TemplateClass
```

- [ ] **Step 1: Write the failing test** (`node --test` via the repo's `npm test`, which runs `src/*.test.ts`)

```ts
test('channels carry distinct names and the pins they declare', () => {
  assert.equal(CHANNELS.stable.name, 'throng-agent'); assert.equal(CHANNELS.beta.name, 'throng-agent-beta');
  assert.equal(CHANNELS.stable.imageVersion, IMAGE_VERSION); assert.equal(CHANNELS.beta.imageVersion, BETA_IMAGE_VERSION);
});
test('makeTemplate embeds the given image version', () => {
  // The e2b Template object exposes its from-image through its serialised form; assert the string `ghcr.io/col/throng-agent:9.9.9` appears in JSON.stringify(makeTemplate('9.9.9')) or in the SDK's documented accessor — read node_modules/e2b to pick the accessor.
});
```

- [ ] **Step 2: Run to verify it fails.** `npm test` → FAIL.
- [ ] **Step 3: Implement.** `build.ts`: `const wanted = process.argv[2] as Channel | undefined;` builds `wanted ? [wanted] : ['stable', 'beta']` sequentially, each `Template.build(makeTemplate(imageVersion), name, …)` through the redacting logger (one logger per name). Workflow: no `npm run build` arg (both); job summary loops both channels printing name and image. `README.md`: a "Channels" section (two names, two pins, "stable moves only by a promotion commit", "soaks run on beta") and the sandbox table labelled as the stable pin. `AGENTS.md`: two templates, which pin is which, `npm run build beta` builds one.
- [ ] **Step 4: Verify.** `npm run typecheck && npm test` green. Do **not** run `npm run build` (it publishes).
- [ ] **Step 5: Commit, push, PR, merge** (`feat(TX-307b): beta template channel: throng-agent-beta with its own image pin`). Merge once CI (typecheck + test only; the build workflow is tag-triggered) is green. PR description states: the first tag will publish `throng-agent-beta` into the E2B team the repo's `E2B_API_KEY` belongs to, replacing any template of that name there.

---

### Task 8: Publish the pre-release image

**Files:** none (git tag on `throng-agent` `main`).

- [ ] **Step 1: Pre-flight** (release skill): on `main`, `git fetch --tags origin`, no modified tracked files, `HEAD == origin/main`, `gh run list --branch main --limit 3` green, Task 6 merged.
- [ ] **Step 2: Tag and push**

```bash
git tag -a v0.5.0-beta.1 -m "v0.5.0-beta.1 — v2 agent block and Codex parity (TX-307 A), a2a-claude 1.4.0 / a2a-codex 2.3.0 (TX-307 B)

<summarise .changeset/tx-307a-agent-block-v2.md and .changeset/tx-307b-wrapper-bumps.md>"
git push origin v0.5.0-beta.1
```

If the push is refused: stop, report, hand over the two commands.

- [ ] **Step 3: Watch and verify the image job**

```bash
gh run watch $(gh run list --workflow="Publish image" --limit 1 --json databaseId --jq '.[0].databaseId') --exit-status || true
gh run view $(gh run list --workflow="Publish image" --limit 1 --json databaseId --jq '.[0].databaseId') --json jobs --jq '.jobs[]|"\(.name): \(.conclusion)"'
gh api /users/col/packages/container/throng-agent/versions --jq '.[0].metadata.container.tags'
```

Expected: `pack: success`, `image: success`, `npm: failure` (record it), tags exactly `["0.5.0-beta.1"]` (no `latest`, no `0.5`). Anything else: stop and report.

---

### Task 9: Rebuild the beta template and hand over

**Files (template repo):** `src/template.ts` already carries `BETA_IMAGE_VERSION = '0.5.0-beta.1'` from Task 7, so no edit; this task tags.

- [ ] **Step 1: Pre-flight** in the template repo: on `main`, up to date, Task 7 merged, image `0.5.0-beta.1` verified in Task 8.
- [ ] **Step 2: Tag and push**

```bash
git tag -a v0.1.0 -m "v0.1.0 — beta channel: throng-agent-beta on agent image 0.5.0-beta.1; stable throng-agent stays on 0.4.2"
git push origin v0.1.0
```

- [ ] **Step 3: Watch** `gh run watch $(gh run list --workflow="Build E2B template" --limit 1 --json databaseId --jq '.[0].databaseId') --exit-status`; read the job summary: two rows, `throng-agent` on `0.4.2`, `throng-agent-beta` on `0.5.0-beta.1`, both built. If the run fails on the missing `E2B_API_KEY` check: report that the secret is unset and stop.
- [ ] **Step 4: Handover.** Update the merged throng-agent PR's description and post one comment on Linear TX-307 (Linear MCP `PostComment` on the issue found by `SearchEntities` "TX-307") containing: image tag published; template names and pins; npm job state and the fix (configure trusted publishing for `@throng/agent` on npmjs.com); the user's steps in order: deploy throngx spec D1; set the ThrongX project template ref to `<team>/throng-agent-beta`; hold an OpenAI API key in org settings; run Codex tasks with a per-task platform override and one ordinary Claude task; record the soak tasks' short ids in a Linear comment for spec F.
