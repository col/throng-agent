# TX-307 C (throng-agent): Codex catalog preflight, no effort list — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Codex adapter keeps no list of reasoning efforts. At boot it asks the Codex CLI the image ships, via `codex debug models` (falling back to `--bundled`), whether the manifest's model is listed and its effort is among that model's `supported_reasoning_levels`, and fails initialise with a precise step and message when not. If the catalog cannot be read it warns and proceeds.

**Architecture:** `validateCodexAgent` drops `REASONING_EFFORTS` and checks `model_reasoning_effort` as a non-blank string. A new `src/catalog/` module resolves the `codex` binary the way `@openai/codex-sdk` does (the same walk `scripts/check-engine-binaries.mjs` already performs), runs the catalog command with a cap, parses it, and returns a `CatalogMismatch` error carrying a boot step name. `CodexEngineAdapter.createA2AServer` runs the preflight before starting the wrapper; `classifyBootError` maps `CatalogMismatch` to its step so core reports `agent.model` / `agent.model_reasoning_effort`.

**Tech Stack:** TypeScript (ESM, tsc), vitest 4, `node:child_process` `execFile`, npm workspaces + Turborepo + Changesets. Pinned `a2a-codex@2.3.0` / `@openai/codex-sdk ^0.174.0` (codex-cli 0.174.0).

**Spec:** `docs/superpowers/specs/2026-12-29-tx-307c-codex-model-catalog-design.md` §4.1 (approved 2026-12-31). Supersedes spec A §5.4's effort enum.

## Global Constraints

- No enumerated effort values anywhere in this repo after this change (`git grep -n '"xhigh"' throng-agent-codex/src` must hit only test fixtures that *fake* a catalog).
- Catalog command, exactly: first `codex debug models`, then on any failure `codex debug models --bundled`; each with a 15 000 ms cap and `maxBuffer` of 16 MiB (the bundled catalog is ~1 MB); stderr ignored (the CLI prints a PATH-alias warning there under some homes); the process env as it is after `injectCredentials`.
- Binary resolution mirrors `findCodexPath()` in `@openai/codex-sdk` 0.174 (target triple from `process.platform`/`process.arch`, `@openai/codex` resolved from the SDK, platform package from that, then `vendor/<triple>/bin/codex`, legacy `vendor/<triple>/codex/codex`), the same walk as `scripts/check-engine-binaries.mjs findCodex()`. The script stays self-contained; a test asserts both resolve the same path on the repo's tree.
- Catalog read failure of both forms is a `log.warn` and a normal boot. A parse of the catalog that succeeds but has no `models` array counts as a failure of that form.
- Model lookup: `slug === codex.model` among entries whose `visibility` is neither `"hide"` nor `"none"`. Effort lookup: `supported_reasoning_levels[].effort` of the matched model. The `--bundled` catalog is the fallback source, so a model absent there but present in the account may still pass when the refresh works; this is by design.
- Error messages, exactly:
  - step `agent.model`: `model "<m>" is not in this Codex CLI's catalog (codex-cli <version>); listed: <comma-separated listed slugs in catalog order>`
  - step `agent.model_reasoning_effort`: `model "<m>" supports reasoning efforts: <comma-separated efforts>; got "<e>"`
  - `<version>` from `codex --version` output (`codex-cli 0.174.0` → `0.174.0`), or `unknown` if that call fails.
- Start log gains `catalogSource: "cli" | "bundled" | "unavailable"` and `catalogModels: <count>`; never the catalog body, never header or credential values.
- Commits `feat(TX-307c): …`, `test(TX-307c): …`, `docs(TX-307c): …`. Push after each task. Root commands `npm ci`, `npm run build`, `npm run typecheck`, `npm test`, then the release tarball check.

## Review Focus

1. **Preflight must never hang a boot**: a `codex` that blocks must be killed at 15 s and treated as a failure of that form. (Task 2: fake runner that never resolves → timeout path.)
2. **No credential in the spawned command line**: the key reaches the CLI through the environment only; arguments are the two constants. (Task 2 asserts the exact argv.)
3. **A boot with no `model_reasoning_effort`** validates the model only and never fails on effort. (Task 3)
4. **A hidden model** (`visibility: "hide"`) is treated as absent so the user learns it is not selectable, matching how the CLI's own picker behaves. (Task 2)
5. **Unsupported-effort message names the model's efforts, not a global list**: `gpt-5.5` reports `low, medium, high, xhigh` while another model reports six. (Task 2)

---

### Task 1: Effort is a non-blank string

**Files:**
- Modify: `throng-agent-codex/src/manifest/codex-agent.ts`
- Test: `throng-agent-codex/src/manifest/codex-agent.test.ts`

**Interfaces:**
- Produces: `CodexSection.model_reasoning_effort?: string` (trimmed, non-blank); `REASONING_EFFORTS` deleted (no longer exported).

- [ ] **Step 1: Rewrite the two effort tests**

```ts
it.each(["low", "ultra", "persistent", "High"])("accepts effort %j verbatim (the CLI judges it)", (effort) => { /* r.ok; section.model_reasoning_effort === effort */ });
it.each(["", "   ", 3, null])("rejects a non-string or blank effort %j on agent.codex.model_reasoning_effort", (effort) => { /* field === "agent.codex.model_reasoning_effort", reason "must be a non-empty string" */ });
it("trims the effort", () => { /* " high " → "high" */ });
```

- [ ] **Step 2: Run to verify they fail.** `npm test -w throng-agent-codex -- src/manifest/codex-agent.test.ts` → FAIL (`persistent`, `High` rejected).
- [ ] **Step 3: Implement** (delete the constant and `isOneOf` use; string + trim + non-blank check).
- [ ] **Step 4: Run to verify they pass**; also `npm test -w throng-agent -- src/integration/contract.test.ts` (fixtures carry `medium`, unaffected).
- [ ] **Step 5: Commit and push**

```bash
git add throng-agent-codex/src/manifest
git commit -m "feat(TX-307c): accept any reasoning effort string; the Codex CLI is the judge"
git push -u origin throng/TX-307c
```

---

### Task 2: `src/catalog/`: binary resolution, catalog read, mismatch check

**Files:**
- Create: `throng-agent-codex/src/catalog/binary.ts`, `throng-agent-codex/src/catalog/catalog.ts`, `throng-agent-codex/src/catalog/index.ts`
- Test: `throng-agent-codex/src/catalog/binary.test.ts`, `throng-agent-codex/src/catalog/catalog.test.ts`

**Interfaces:**
- Produces:

```ts
// binary.ts
export function resolveCodexBinary(fromDir?: string): string;           // throws Error("cannot find the codex binary: …") when absent
// catalog.ts
export interface CatalogModel { slug: string; visibility?: string; supported_reasoning_levels?: Array<{ effort: string }>; default_reasoning_level?: string }
export interface CatalogRead { source: "cli" | "bundled"; models: CatalogModel[]; cliVersion: string }
export type CatalogResult = CatalogRead | { source: "unavailable"; reason: string };
export interface CatalogDeps { run?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>; timeoutMs?: number }
export async function readCatalog(bin: string, env?: NodeJS.ProcessEnv, deps?: CatalogDeps): Promise<CatalogResult>;
export class CatalogMismatch extends Error { constructor(readonly step: "agent.model" | "agent.model_reasoning_effort", message: string) }
export function checkAgainstCatalog(read: CatalogRead, model: string, effort: string | undefined): void;   // throws CatalogMismatch
export const CATALOG_TIMEOUT_MS = 15_000;
```

The default `run` is `execFile(bin, args, { env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true })` resolving stdout. `readCatalog` tries `["debug","models"]` then `["debug","models","--bundled"]`; `cliVersion` from `["--version"]` (on failure `"unknown"`).

- [ ] **Step 1: Write the failing tests**

`binary.test.ts`:

```ts
it("resolves the same codex path as scripts/check-engine-binaries.mjs on this tree", () => { /* spawn `node scripts/check-engine-binaries.mjs throng-agent` from the repo root, parse the `codex <version> <path>` line, compare with resolveCodexBinary(join(repoRoot, "throng-agent")) */ });
it("throws naming @openai/codex when resolution fails from an empty directory");
```

`catalog.test.ts` (all with a fake `run`):

```ts
it("reads the cli catalog and reports source cli with the model count and version");
it("falls back to --bundled when the cli form fails, with source bundled");
it("reports unavailable with a reason when both forms fail, and never throws");
it("passes argv exactly [debug, models] then [debug, models, --bundled]; never a credential");   // Review Focus 2
it("treats a form that times out as failed", async () => { /* run never resolves for the first call; timeoutMs: 20 */ });  // Review Focus 1
it("treats a catalog without a models array as a failed form");
it("checkAgainstCatalog accepts a listed model with a supported effort and with no effort");       // Review Focus 3
it("rejects an unlisted model with step agent.model and the listed slugs in order");
it("treats a hidden model as unlisted");                                                           // Review Focus 4
it("rejects an unsupported effort naming only that model's efforts", () => { /* gpt-5.5 → "low, medium, high, xhigh" */ });  // Review Focus 5
```

Fixture: a small catalog JSON in the test file shaped like the real output (`{ models: [ { slug, visibility, priority, default_reasoning_level, supported_reasoning_levels: [{ effort, description }] } ] }`).

- [ ] **Step 2: Run to verify they fail.** `npm test -w throng-agent-codex -- src/catalog` → FAIL (module missing).
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run to verify they pass.**
- [ ] **Step 5: Commit and push:** `feat(TX-307c): read the image's Codex catalog and check model and effort against it`

---

### Task 3: Preflight in the adapter and the boot step mapping

**Files:**
- Modify: `throng-agent-codex/src/adapter.ts`
- Test: `throng-agent-codex/src/adapter.test.ts`

**Interfaces:**
- Consumes: Task 2's module.
- Produces: `CodexEngineAdapter.classifyBootError(err, manifest): string | undefined` returning `err.step` for a `CatalogMismatch`, else `undefined`. `createA2AServer(config)`: resolve binary → `readCatalog(bin, process.env)` → if `source !== "unavailable"` call `checkAgainstCatalog(read, config.codex.model, config.codex.configOverrides?.model_reasoning_effort)` → log (with `catalogSource`, `catalogModels`) → `createA2AServer(config)` from a2a-codex. A binary-resolution failure is logged as `catalogSource: "unavailable"` with its reason and the boot proceeds (the wrapper will report the missing binary itself).

Test seams: the adapter takes an optional constructor argument `{ catalog?: { resolveBinary, readCatalog } }` defaulting to the real module, so tests inject fakes without mocking `node:child_process`.

- [ ] **Step 1: Write the failing tests**

```ts
it("fails the boot with step agent.model when the model is not in the catalog", async () => { /* fake readCatalog returns a catalog without the model; expect createA2AServer to reject with CatalogMismatch; classifyBootError(err) === "agent.model" */ });
it("fails with step agent.model_reasoning_effort when the effort is unsupported");
it("starts the wrapper when the catalog is unavailable and logs catalogSource unavailable");
it("starts the wrapper when the model and effort are listed and logs catalogSource and catalogModels");
it("classifyBootError returns undefined for other errors");
```

- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify they pass**; `npm run typecheck && npm test` across the workspace; the boot integration test (`throng-agent/src/integration/boot.test.ts`) still reaches `ready` with its mocked a2a-codex (it does not mock the catalog: on the repo tree the real binary resolves and the real `--bundled` catalog lists `gpt-5.5` with `medium`, which the fixture uses; if the CI runner cannot run the binary, inject a fake catalog in that test rather than weakening the assertion).
- [ ] **Step 5: Commit and push:** `feat(TX-307c): check the manifest's model and effort against the Codex CLI catalog at boot`

---

### Task 4: Docs, changeset, verification, PR, merge

**Files:**
- Modify: `docs/manifest.md` (effort row; new "Catalog preflight" paragraph in the `agent.codex` section: what is run, the fallback, the two failure steps and their messages, "unavailable → proceeds"), `docs/development.md` (one line under the Codex adapter row)
- Create: `.changeset/tx-307c-codex-catalog-preflight.md` (`"throng-agent-codex": minor`)

- [ ] **Step 1: Write docs and changeset.** Changeset body: effort is no longer an enum; the boot preflight and its steps; why (no list in any repo is authoritative; the CLI is).
- [ ] **Step 2: Verify:** `npm ci && npm run build && npm run typecheck && npm test && npm run pack:release && node scripts/check-release-tarball.mjs dist-release/throng-agent.tgz` green; `git grep -n 'REASONING_EFFORTS'` empty.
- [ ] **Step 3: Commit, push, mark the PR ready, merge when CI is green** (the user has asked for the work to be published). Do not tag: the next image release is a separate step the user drives with the release skill.
