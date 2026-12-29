# TX-307 A: Codex adapter parity and the v2 `agent` block — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `/api/initialise` manifest with `agent.platform: "codex"` boots a Codex agent with no guard rails, the Throng system prompt, model and effort, MCP tools, attachments, web search and a long-lived thread, through a restructured `agent` block that both engines share and that rejects what it does not understand.

**Architecture:** `@throng/agent-core` learns the v2 `agent` block: it validates the shared `interactions` key, enforces one engine-named section, and hands each adapter `{ platform, auth, interactions, section, legacy }` instead of the raw manifest. The Claude adapter reads its section (or, when absent, today's flat keys as a deprecated legacy mode that translates `bypassPermissions` into `interactions.mode: "allow-all"`). The Codex adapter accepts only the section, maps it onto a2a-codex (effort via `configOverrides.model_reasoning_effort`, prompt via `developerInstructions`, `interactions` verbatim), fixes the sandbox-level settings itself, and gains the same billing guarantee as Claude. Contract fixtures pin the exact bytes throngx will send.

**Tech Stack:** TypeScript (ESM, `tsc`), vitest 4, npm workspaces + Turborepo + Changesets. Pinned `a2a-claude@1.1.0`, `a2a-codex@2.1.0`. Node ≥ 22.

**Spec:** `docs/superpowers/specs/2026-12-29-tx-307a-codex-adapter-parity-design.md` (copy of the approved design in `col/throngx`).

## Global Constraints

- No dependency bumps: everything targets `a2a-claude@1.1.0` and `a2a-codex@2.1.0` as pinned in `throng-agent-claude/package.json` and `throng-agent-codex/package.json`.
- Every rejection is a `FieldError` `{ field, reason }` with the full dotted path (`agent.codex.model_reasoning_effort`) and a reason naming the accepted values, matching `packages/core/src/manifest/validate.ts` style.
- Key names inside an engine section are the wrapper's field names in snake_case; where the wrapper has no field, the engine's own config name (`model_reasoning_effort`).
- `interactions.mode` accepted values, exactly: `auto`, `ask`, `allow-all`.
- Codex `model_reasoning_effort` accepted values, exactly: `none, minimal, low, medium, high, xhigh, max, ultra` (case-sensitive, no normalisation).
- Codex fixed settings: `skipGitRepoCheck: true`, `session.ttl: 2_592_000_000` (30 days), `timeouts.prompt: 0`.
- Codex credential scrub adds `CODEX_API_KEY`; `RESERVED_ENV_KEYS` adds `CODEX_API_KEY`, `CODEX_HOME`, `OPENAI_BASE_URL`.
- No header, token or instruction text is ever logged. Log lines go through `log` from `@throng/agent-core`.
- No legacy (flat) shape for Codex. Legacy flat shape for Claude is accepted with one `log.warn` per validation.
- `configOverrides` is never a manifest key; the adapter builds it internally.
- Conventional commits as the repo uses them: `feat(TX-307a): …`, `test(TX-307a): …`, `docs(TX-307a): …`.
- Run from the repo root: `npm run build`, `npm run typecheck`, `npm test` (turbo across workspaces). Per-package: `npm test -w <pkg> -- <file>`.

## Review Focus

Input classes the spec implies that a person will hit; each has its pinning test in the owning task.

1. **Explicit `null`** for `agent.interactions`, `agent.codex`, `agent.claude` must be "present and wrong type" (a field error), not "absent". (Task 1, Task 4)
2. **Today's boot test manifest** (`platform: claude`, `permission_mode: "plan"`, no `interactions`) must still boot with `permissionMode: "plan"` and no `interactions` set; legacy mode only translates `bypassPermissions`. (Task 3)
3. **`additional_directories` already naming the attachments dir** must not produce a duplicate entry; a non-string entry is a field error. (Task 4, Task 5)
4. **Effort case** (`"High"`) is rejected, not normalised: throngx lowercases, so a mixed-case value is a caller bug. (Task 4)
5. **`CODEX_HOME` blank or whitespace** is treated as unset by the on-disk guard, matching a2a-codex's `codexHome()`. (Task 6)

---

### Task 1: Core: split and validate the v2 `agent` block

**Files:**
- Create: `packages/core/src/manifest/agent-block.ts`
- Test: `packages/core/src/manifest/agent-block.test.ts`

**Interfaces:**
- Consumes: `FieldError` from `./types.js`.
- Produces:

```ts
export const INTERACTION_MODES = ["auto", "ask", "allow-all"] as const;
export type InteractionMode = (typeof INTERACTION_MODES)[number];

/** Structural twin of @a2a-wrapper/core's InteractionsConfig; core cannot import the wrappers. */
export interface InteractionsConfig {
  mode?: InteractionMode;
  timeoutMs?: number;
  authTimeoutMs?: number;
  onTimeout?: "fail" | "deny";
  autoAnswer?: unknown[];
}

/** What an adapter's validateAgent receives: the shared keys resolved, its own section, and whatever else was at agent level. */
export interface AgentInput {
  platform: string;
  /** Raw `agent.auth`; undefined when absent. Resolved by the adapter (resolveAuth). */
  auth: unknown;
  interactions: InteractionsConfig | undefined;
  /** `agent[platform]`; undefined when absent. */
  section: Record<string, unknown> | undefined;
  /** Every agent-level key other than platform, auth, interactions and the engine section. */
  legacy: Record<string, unknown>;
}

export type SplitResult = { ok: true; input: AgentInput } | { ok: false; errors: FieldError[] };

/** `platforms` is every registered platform key, so another engine's section can be named in the error. */
export function splitAgentBlock(agent: Record<string, unknown>, platform: string, platforms: readonly string[]): SplitResult;
```

Rules `splitAgentBlock` enforces (and nothing more; section contents belong to the adapter):
- `interactions` present but not a plain object (including `null`) → `agent.interactions: must be an object`.
- `interactions.mode` present and not in `INTERACTION_MODES` → `agent.interactions.mode: must be one of auto/ask/allow-all`.
- `timeoutMs` / `authTimeoutMs` present and not a positive integer → `agent.interactions.<key>: must be a positive integer`; `onTimeout` not `fail`/`deny` → `must be one of fail/deny`; `autoAnswer` not an array → `must be a list`.
- Any other key under `interactions` → `agent.interactions.<key>: is not an interactions setting`.
- `agent[platform]` present but not a plain object (including `null`) → `agent.<platform>: must be an object`.
- For every `p` in `platforms` with `p !== platform` and `p in agent` → `agent.<p>: does not belong to platform <platform>`.
- Everything else at agent level (minus `platform`, `auth`, `interactions`, `agent[platform]`) goes into `legacy` untouched.

- [ ] **Step 1: Write the failing tests** in `agent-block.test.ts`

```ts
const platforms = ["claude", "codex"];
it("splits shared keys, the section and legacy keys", () => {
  const r = splitAgentBlock({ platform: "codex", auth: { type: "api_key", token: "t" }, interactions: { mode: "allow-all" }, codex: { model: "m" }, stray: 1 }, "codex", platforms);
  expect(r).toEqual({ ok: true, input: { platform: "codex", auth: { type: "api_key", token: "t" }, interactions: { mode: "allow-all" }, section: { model: "m" }, legacy: { stray: 1 } } });
});
it("leaves interactions and section undefined when absent, auth undefined when absent");
it.each([null, 5, "allow-all", []])("rejects interactions %j as agent.interactions must be an object");
it("rejects an unknown interactions mode on agent.interactions.mode");
it("passes timeoutMs, authTimeoutMs, onTimeout and autoAnswer through verbatim");
it.each([["timeoutMs", 0], ["timeoutMs", 1.5], ["authTimeoutMs", -1], ["onTimeout", "retry"], ["autoAnswer", {}]])("rejects a malformed %s");
it("rejects an unknown interactions key on agent.interactions.<key>");
it.each([null, "x", []])("rejects a non-object section %j as agent.codex must be an object");
it("rejects another platform's section: agent.claude does not belong to platform codex");
it("reports several errors at once (bad mode + foreign section)");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w @throng/agent-core -- src/manifest/agent-block.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `agent-block.ts`** with the interface above. Use the same `isObject` helper idiom as `validate.ts`.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -w @throng/agent-core -- src/manifest/agent-block.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/manifest/agent-block.ts packages/core/src/manifest/agent-block.test.ts
git commit -m "feat(TX-307a): split and validate the v2 agent block in core"
```

---

### Task 2: Core: route the split block through `validate()` and the adapter interface

**Files:**
- Modify: `packages/core/src/engine/adapter.ts`, `packages/core/src/manifest/validate.ts`, `packages/core/src/index.ts`
- Modify (compile + behaviour-preserving shims, finished properly in Tasks 3–4): `throng-agent-claude/src/manifest/claude-agent.ts`, `throng-agent-codex/src/manifest/codex-agent.ts`, and their tests
- Test: `packages/core/src/manifest/validate.test.ts`, `packages/core/src/task-run.test.ts`

**Interfaces:**
- Consumes: `splitAgentBlock`, `AgentInput` (Task 1).
- Produces: the new adapter contract every later task implements:

```ts
// engine/adapter.ts
validateAgent(input: AgentInput, env: Env): AgentResult<TAgent>;
```

`validate()` change: after `adapter` is resolved, call `splitAgentBlock(input.agent, platform, Object.keys(registry))`; on `ok: false` push its errors and skip the adapter call; on `ok: true` call `adapter.validateAgent(split.input, env)`. `index.ts` exports `splitAgentBlock`, `INTERACTION_MODES`, and the types `AgentInput`, `InteractionsConfig`, `InteractionMode`.

Shims so the workspace keeps compiling and today's tests keep passing:
- Claude `validateClaudeAgent(input: AgentInput, env)`: `const a = input.section ?? input.legacy;` then exactly today's checks over `a`, with `resolveAuth({ auth: input.auth }, env, CLAUDE_AUTH_SCHEMES)`. Error paths stay `agent.<key>` for now (Task 3 finalises).
- Codex `validateCodexAgent(input: AgentInput, env)`: same pattern. (Task 4 replaces it.)
- Both adapters' `validateAgent` signatures change to `(input: AgentInput, env: Env)`.
- Test helpers: in each adapter test file add `const agentInput = (agent: Record<string, unknown>) => splitAgentBlock({ platform, ...agent }, platform, ["claude", "codex"])` unwrapped to `.input`, and rewrite call sites `validateXAgent({ agent: {...} }, env)` → `validateXAgent(agentInput({...}), env)`. Tests that asserted "requires the agent block"/"non-object agent block" move to `validate.test.ts` (core owns that check already) and are deleted from the adapter tests.

- [ ] **Step 1: Write the failing tests**

In `validate.test.ts`, replace the echo adapter with one that echoes `input` (the `AgentInput`) and add:

```ts
it("hands the adapter the split block: section for its own platform, legacy for the rest", () => {
  const r = validate({ ...okInput, agent: { platform: "test", test: { model: "m" }, extra: true, interactions: { mode: "auto" } } }, registry);
  expect(r.ok && r.manifest.agent).toEqual({ platform: "test", auth: undefined, interactions: { mode: "auto" }, section: { model: "m" }, legacy: { extra: true } });
});
it("folds splitAgentBlock errors into the 400 and does not call the adapter", () => { /* registry { test, other }; send agent: { platform: "test", other: {} } ; expect field "agent.other"; expect echo spy not called */ });
```

In `task-run.test.ts`, change the fake `adapter()`'s `validateAgent` to `(input: AgentInput) => ({ ok: true, agent: input })` and keep all existing assertions.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run typecheck` then `npm test -w @throng/agent-core -- src/manifest/validate.test.ts`
Expected: typecheck errors on the old signature; validate tests FAIL on the new assertions.

- [ ] **Step 3: Implement** the `validate()` wiring, the interface change, the exports and the two adapter shims plus test helpers.

- [ ] **Step 4: Verify the whole workspace**

Run: `npm run typecheck && npm test`
Expected: all green, including both adapters' existing tests via the helper.

- [ ] **Step 5: Commit**

```bash
git add packages/core throng-agent-claude throng-agent-codex
git commit -m "feat(TX-307a): hand adapters the split agent block (AgentInput)"
```

---

### Task 3: Claude adapter: v2 section, legacy mode, `interactions`

**Files:**
- Modify: `throng-agent-claude/src/manifest/claude-agent.ts`, `throng-agent-claude/src/config/build.ts`, `throng-agent-claude/src/adapter.ts`
- Test: `throng-agent-claude/src/manifest/claude-agent.test.ts`, `throng-agent-claude/src/config/build.test.ts`, `throng-agent/src/integration/boot.test.ts` (unchanged input; it is Review Focus 2's pin, confirm it still passes)

**Interfaces:**
- Consumes: `AgentInput`, `InteractionsConfig` (core).
- Produces:

```ts
export const CLAUDE_SECTION_KEYS = ["model", "effort", "thinking", "permission_mode", "system_prompt_append", "custom_system_prompt", "allowed_tools", "disallowed_tools", "max_turns", "output_format", "plugins"] as const;
export interface ResolvedClaudeAgent {
  keys: Record<string, unknown>;          // the section (or legacy) keys, minus auth — as today
  plugins: ResolvedPlugins;
  auth: ResolvedAuth | null;
  interactions: InteractionsConfig | undefined;   // NEW: after legacy translation
  legacy: boolean;                         // NEW: true when the flat shape was read
}
```

Rules added to `validateClaudeAgent`:
- `input.section !== undefined`: every key of `input.legacy` → `agent.<key>: belongs in agent.claude`; every key of `section` not in `CLAUDE_SECTION_KEYS` → `agent.claude.<key>: is not a claude setting`; field prefix for all existing checks becomes `agent.claude.`.
- `input.section === undefined` (legacy): keys come from `input.legacy`; a key not in `CLAUDE_SECTION_KEYS` → `agent.<key>: is not a claude setting`; `log.warn("agent block uses the deprecated flat claude shape; move these keys into agent.claude", { keys })` once; if `legacy.permission_mode === "bypassPermissions"` and `input.interactions === undefined`, `interactions = { mode: "allow-all" }`.
- Both modes: `interactions?.mode === "allow-all"` and `permission_mode` present and `!== "bypassPermissions"` → `<prefix>permission_mode: must be bypassPermissions (or absent) under interactions.mode allow-all`.
- Both modes: `system_prompt_append` and `custom_system_prompt` both present → `<prefix>custom_system_prompt: cannot be combined with system_prompt_append`.

`build.ts`: `if (manifest.agent.interactions) overrides.interactions = manifest.agent.interactions;` (verbatim; a2a-claude's `applyAllowAll` does the rest). Nothing else changes. `adapter.ts` logs `interactions: config.interactions?.mode` on the "starting Claude A2A server" line.

- [ ] **Step 1: Write the failing tests**

`claude-agent.test.ts` (using the Task 2 helper; `legacyInput` = helper with flat keys, `v2Input` = helper with `claude: {...}`):

```ts
it("v2: reads the claude section and reports errors under agent.claude.*", () => { /* claude: { effort: "huge" } → field "agent.claude.effort" */ });
it("v2: rejects unknown section keys", () => { /* claude: { nonsense: 1 } → "agent.claude.nonsense" reason "is not a claude setting" */ });
it("v2: rejects legacy keys alongside a section", () => { /* claude: {}, permission_mode: "plan" → "agent.permission_mode" reason "belongs in agent.claude" */ });
it("legacy: reads flat keys, flags legacy, warns once with the key list", () => { /* spy on log.warn; expect r.agent.legacy === true; warn called once with { keys: [...] } */ });
it("legacy: translates permission_mode bypassPermissions into interactions allow-all when none was sent");
it("legacy: permission_mode plan stays plan with no interactions", () => { /* Review Focus 2: r.agent.interactions === undefined; keys.permission_mode === "plan" */ });
it("legacy: an explicit interactions block wins and is not overwritten", () => { /* interactions { mode: "auto" } + bypassPermissions → interactions.mode "auto" */ });
it.each(["v2", "legacy"])("%s: rejects a non-bypass permission_mode under allow-all");
it.each(["v2", "legacy"])("%s: rejects system_prompt_append together with custom_system_prompt");
it("legacy: rejects an unknown flat key", () => { /* foo: 1 → "agent.foo" */ });
```

`build.test.ts`:

```ts
it("passes interactions through verbatim", () => { expect(buildAgentConfig(manifest({}, EMPTY_PLUGINS, { agent: { keys: {}, plugins: EMPTY_PLUGINS, auth: null, interactions: { mode: "allow-all" }, legacy: false } }), "/w").interactions).toEqual({ mode: "allow-all" }); });
it("leaves interactions unset when the manifest carries none");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w throng-agent-claude`
Expected: new tests FAIL.

- [ ] **Step 3: Implement** per the rules above. Update the `manifest()` fixture helper in `build.test.ts` so `agent` carries `interactions: undefined, legacy: false` by default.

- [ ] **Step 4: Run to verify they pass, including the untouched boot test**

Run: `npm run typecheck && npm test`
Expected: PASS; `throng-agent/src/integration/boot.test.ts` still green with its `permission_mode: "plan"` legacy input.

- [ ] **Step 5: Commit**

```bash
git add throng-agent-claude
git commit -m "feat(TX-307a): claude adapter reads agent.claude, keeps the flat shape as legacy, translates bypass into interactions"
```

---

### Task 4: Codex adapter: validate the v2 section

**Files:**
- Modify: `throng-agent-codex/src/manifest/codex-agent.ts`
- Test: `throng-agent-codex/src/manifest/codex-agent.test.ts`

**Interfaces:**
- Consumes: `AgentInput`, `InteractionsConfig`, `resolveAuth` (core).
- Produces:

```ts
export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
export const SANDBOX_MODES = ["read-only", "workspace-write", "danger-full-access"] as const;
export const APPROVAL_POLICIES = ["never", "on-failure"] as const;
export const WEB_SEARCH_MODES = ["disabled", "cached", "live"] as const;
export interface CodexSection {
  model: string;
  model_reasoning_effort?: (typeof REASONING_EFFORTS)[number];
  developer_instructions?: string;          // trimmed, non-blank; blank input is dropped
  web_search_mode?: (typeof WEB_SEARCH_MODES)[number];
  sandbox_mode?: (typeof SANDBOX_MODES)[number];
  approval_policy?: (typeof APPROVAL_POLICIES)[number];
  network_access_enabled?: boolean;
  additional_directories?: string[];
}
export const CODEX_SECTION_KEYS: readonly (keyof CodexSection)[];
export interface ResolvedCodexAgent {
  section: CodexSection;
  auth: ResolvedAuth | null;
  interactions: InteractionsConfig | undefined;
}
```

Rules:
- Any key in `input.legacy` → `agent.<key>: codex settings belong in agent.codex`.
- `input.section === undefined` → `agent.codex: is required`.
- Unknown section key → `agent.codex.<key>: is not a codex setting`.
- `model` missing or blank → `agent.codex.model: must be a non-empty string`.
- Enums as listed, errors `must be one of …`; `network_access_enabled` non-boolean → `must be a boolean`; `additional_directories` not an array of non-empty strings → `must be a list of non-empty strings`; `developer_instructions` non-string → `must be a string`, blank → omitted from `section`.
- `interactions?.mode === "allow-all"`: `sandbox_mode` present and `!== "danger-full-access"` → `agent.codex.sandbox_mode: must be danger-full-access (or absent) under interactions.mode allow-all`; `network_access_enabled === false` → `agent.codex.network_access_enabled: must be true (or absent) under interactions.mode allow-all`.
- `auth` via `resolveAuth({ auth: input.auth }, env, CODEX_AUTH_SCHEMES)` (unchanged behaviour).

- [ ] **Step 1: Write the failing tests** (helper from Task 2; `codexInput = (section, extra = {}) => agentInput({ codex: section, ...extra })`)

```ts
it("requires agent.codex", () => { /* agentInput({}) → field "agent.codex" reason "is required" */ });
it("rejects a null section", () => { /* splitAgentBlock already: field "agent.codex" "must be an object" — assert through validate() with the real adapter in Task 7; here assert codexInput cannot be built with null */ });
it("rejects legacy flat keys", () => { /* agentInput({ codex: { model: "m" }, system_prompt_append: "x", effort: "high" }) → fields "agent.system_prompt_append", "agent.effort" */ });
it("requires model", () => { /* codexInput({}) → "agent.codex.model" */ });
it("rejects an unknown section key", () => { /* codexInput({ model: "m", foo: 1 }) → "agent.codex.foo" */ });
it.each(REASONING_EFFORTS)("accepts effort %s");
it.each(["High", "xtra", 3])("rejects effort %j without normalising");   // Review Focus 4
it.each(WEB_SEARCH_MODES)("accepts web_search_mode %s"); it("rejects web_search_mode nope");
it("drops a blank developer_instructions and keeps a trimmed one");
it("rejects additional_directories with a non-string entry");            // Review Focus 3
it("rejects sandbox_mode workspace-write under allow-all");
it("rejects network_access_enabled false under allow-all");
it("accepts sandbox_mode danger-full-access and network true under allow-all");
it("accepts workspace-write when interactions is absent");
it("carries interactions onto the resolved agent");
it("resolves auth exactly as before (api_key block, env fallback, oauth rejected, blank token)");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w throng-agent-codex -- src/manifest/codex-agent.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `validateCodexAgent(input: AgentInput, env: Env): AgentResult<ResolvedCodexAgent>` and the exported constants.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -w throng-agent-codex -- src/manifest/codex-agent.test.ts`
Expected: PASS. (`build.test.ts` and `adapter.test.ts` will fail to typecheck until Task 5; that is expected at this commit — run the single file.)

- [ ] **Step 5: Commit**

```bash
git add throng-agent-codex/src/manifest
git commit -m "feat(TX-307a): codex adapter validates the strict agent.codex section"
```

---

### Task 5: Codex adapter: build the a2a-codex config

**Files:**
- Modify: `throng-agent-codex/src/config/build.ts`, `throng-agent-codex/src/adapter.ts`
- Test: `throng-agent-codex/src/config/build.test.ts`

**Interfaces:**
- Consumes: `ResolvedCodexAgent` (Task 4).
- Produces:

```ts
export const CODEX_SESSION_TTL_MS = 2_592_000_000;
export function buildAgentConfig(manifest: Manifest<ResolvedCodexAgent>, workingDirectory: string, additionalDirectories: string[] = []): Required<AgentConfig>;
```

Mapping (`s = manifest.agent.section`):

| Source | Target |
| --- | --- |
| `s.model` | `codex.model` |
| `s.model_reasoning_effort` | `codex.configOverrides = { model_reasoning_effort }` (only when set) |
| `s.developer_instructions` | `codex.developerInstructions` |
| `s.web_search_mode` / `sandbox_mode` / `approval_policy` / `network_access_enabled` | `codex.webSearchMode` / `sandboxMode` / `approvalPolicy` / `networkAccessEnabled` |
| `[...(s.additional_directories ?? []), ...additionalDirectories]` deduplicated, in that order | `codex.additionalDirectories` (only when non-empty) |
| `manifest.agent.interactions` | `interactions` (verbatim, only when set) |
| fixed | `codex.skipGitRepoCheck: true`, `session: { ttl: CODEX_SESSION_TTL_MS }`, `timeouts: { prompt: 0 }` |
| unchanged | `agentCard`, `server`, `mcp` |

`CodexEngineAdapter.buildAgentConfig(manifest, workingDirectory, additionalDirectories)` forwards the third argument. The "starting Codex A2A server" log adds `interactions: config.interactions?.mode`, `webSearchMode`, `modelReasoningEffort: config.codex?.configOverrides?.model_reasoning_effort`.

- [ ] **Step 1: Write the failing tests** (update the `manifest()` helper to take a `CodexSection` and optional `interactions`)

```ts
it("maps the section onto the codex block", () => { /* model, effort → configOverrides.model_reasoning_effort === "high", developerInstructions, webSearchMode "live", sandbox/approval/network */ });
it("leaves configOverrides unset when no effort was sent");
it("passes interactions through verbatim and leaves it unset when absent");
it("fixes skipGitRepoCheck, a 30-day session ttl and a disabled prompt timeout", () => { expect(cfg.codex.skipGitRepoCheck).toBe(true); expect(cfg.session.ttl).toBe(2_592_000_000); expect(cfg.timeouts.prompt).toBe(0); });
it("merges core's additional directories after the manifest's and deduplicates", () => { /* section ["/w/attachments", "/opt/x"], core ["/w/attachments"] → ["/w/attachments", "/opt/x"] */ });  // Review Focus 3
it("leaves additionalDirectories unset when both are empty");
it("keeps card name, 0.0.0.0 bind, advertise protocol and mcp passthrough (existing tests, re-targeted to the new helper)");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w throng-agent-codex -- src/config/build.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `build.ts` and the adapter forwarding + log line.

- [ ] **Step 4: Verify the package and the workspace**

Run: `npm run typecheck && npm test`
Expected: PASS (adapter.test.ts compiles again with the new `ResolvedCodexAgent` shape: update its casts to `{ section: { model: "m" }, auth, interactions: undefined }`).

- [ ] **Step 5: Commit**

```bash
git add throng-agent-codex
git commit -m "feat(TX-307a): codex adapter maps agent.codex onto a2a-codex with Throng's fixed sandbox settings"
```

---

### Task 6: Codex credential guarantee

**Files:**
- Modify: `throng-agent-codex/src/config/credentials.ts`, `throng-agent-codex/src/adapter.ts`, `packages/core/src/task-run.ts` (`RESERVED_ENV_KEYS`)
- Create: `throng-agent-codex/src/config/credentials.test.ts`
- Test: `throng-agent-codex/src/adapter.test.ts`, `packages/core/src/task-run.test.ts`

**Interfaces:**
- Produces:

```ts
export const CODEX_AUTH_ALSO_SCRUB: readonly string[] = ["CODEX_API_KEY"];
/** Default codexHome: CODEX_HOME when non-blank after trim, else join(homedir(), ".codex") — the same rule a2a-codex applies. */
export function assertNoCodexCredentialOnDisk(codexHome?: string): void;
```

Rules: throws `Error` naming the path when `<codexHome>/auth.json` exists, or `<codexHome>/config.toml` matches `/^[ \t]*cli_auth_credentials_store[ \t]*=[ \t]*["'](keyring|auto)["']/m`. Absent, unreadable or unparseable files are fine. `injectCredentials` calls it first, then `applyAuth(manifest.agent.auth, CODEX_AUTH_SCHEMES, CODEX_AUTH_ALSO_SCRUB)`. `RESERVED_ENV_KEYS` gains `"CODEX_API_KEY"`, `"CODEX_HOME"`, `"OPENAI_BASE_URL"`, with a doc-comment line each in the existing style. Replace the stale paragraph in `credentials.ts` (lines 1–12) with why the guard exists (a2a-codex's `fallbackApiKey` precedence).

- [ ] **Step 1: Write the failing tests**

`credentials.test.ts` (temp dirs like the Claude credentials test):

```ts
it("passes when the directory does not exist");
it("throws naming auth.json when it exists");
it("throws when config.toml selects a keyring store", () => { /* 'cli_auth_credentials_store = "keyring"' and "auto" */ });
it("passes when config.toml selects the file store or has no such key");
it("treats a blank CODEX_HOME as unset", () => { /* set process.env.CODEX_HOME = "  "; mock os.homedir → temp; auth.json under temp/.codex → throws */ });  // Review Focus 5
it("does not accept CODEX_API_KEY as a source", () => { expect(CODEX_AUTH_SCHEMES.map(s => s.env)).not.toContain("CODEX_API_KEY"); });
```

`adapter.test.ts` (extend `CREDENTIAL_VARS` with `CODEX_AUTH_ALSO_SCRUB`, mock `node:os.homedir` and point HOME at a temp dir as the Claude adapter test does):

```ts
it("scrubs an ambient CODEX_API_KEY when applying the api key");
it("scrubs CODEX_API_KEY even when no auth was resolved");
it("refuses to inject when ~/.codex/auth.json exists");
it.each(["CODEX_API_KEY", "CODEX_HOME", "OPENAI_BASE_URL"])("RESERVED_ENV_KEYS reserves %s");
```

`task-run.test.ts`: extend the existing reserved-keys assertion (search `RESERVED_ENV_KEYS`) with the three names.

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w throng-agent-codex && npm test -w @throng/agent-core -- src/task-run.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run to verify they pass**

Run: `npm run typecheck && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add throng-agent-codex packages/core/src/task-run.ts packages/core/src/task-run.test.ts
git commit -m "feat(TX-307a): codex billing guarantee: scrub CODEX_API_KEY, reserve CODEX_HOME, refuse an on-disk login"
```

---

### Task 7: Contract fixtures and the app-level contract test

**Files:**
- Create: `throng-agent/fixtures/manifest-v2-claude.json`, `throng-agent/fixtures/manifest-v2-codex.json`, `throng-agent/fixtures/manifest-v1-claude.json`
- Create: `throng-agent/src/integration/contract.test.ts`

**Interfaces:**
- Consumes: `validate`, `createRegistry`; each adapter's `buildAgentConfig` through `r.adapter`.
- Produces: the three fixtures spec D copies verbatim into throngx.

Fixture content (every value a placeholder throngx can reproduce; `credentials.token`, `auth.token`, MCP bearer are the literal string `"REDACTED"`):

Common top level: `repos: [{ url: "https://github.com/acme/app", ref: "main", dest: "app", primary: true }]`, `setup_commands: ["npm ci"]`, `credentials: { url: "https://throng.example/api/credentials", token: "REDACTED" }`, `user_identity: { name: "Throng Agent", email: "agent@throng.dev" }`, `attachments: [{ filename: "brief.pdf", content_type: "application/pdf", url: "https://storage.example/brief.pdf" }]`, `mcp_servers: { throng: { type: "http", url: "https://throng.example/orgs/00000000-0000-0000-0000-000000000000/mcp", headers: { Authorization: "Bearer REDACTED" } } }`, `env: {}`, `secrets: {}`.

- `manifest-v2-claude.json` agent: `{ platform: "claude", auth: { type: "oauth", token: "REDACTED" }, interactions: { mode: "allow-all" }, claude: { model: "claude-opus-5", effort: "medium", thinking: { type: "adaptive" }, system_prompt_append: "You are working on …", plugins: [{ name: "superpowers", marketplace: "obra/superpowers-marketplace", marketplace_id: "superpowers-marketplace", ref: "main" }] } }` — no `permission_mode`.
- `manifest-v2-codex.json` agent: `{ platform: "codex", auth: { type: "api_key", token: "REDACTED" }, interactions: { mode: "allow-all" }, codex: { model: "gpt-5.5", model_reasoning_effort: "medium", developer_instructions: "You are working on …", web_search_mode: "live" } }`.
- `manifest-v1-claude.json` agent (what throngx sends today, from `lib/throng/agents/manifest.ex agent_block/2`): `{ platform: "claude", auth: { type: "oauth", token: "REDACTED" }, model: "claude-opus-5", effort: "medium", thinking: { type: "adaptive" }, plugins: [ …same… ], permission_mode: "bypassPermissions", system_prompt_append: "You are working on …" }`.

- [ ] **Step 1: Write the failing tests** (`readFileSync(new URL("../../fixtures/<name>", import.meta.url))`; no credential injection happens in `validate`/`buildAgentConfig`, so no env or HOME handling is needed)

```ts
it("v2 claude: validates and yields allow-all, project settingSources, plugins and the prompt", () => {
  const r = validate(v2claude, createRegistry()); expect(r.ok).toBe(true);
  const cfg = r.adapter.buildAgentConfig(r.manifest, "/home/user/workspace/app", ["/home/user/workspace/attachments"]);
  expect(cfg.interactions).toEqual({ mode: "allow-all" }); expect(cfg.claude.systemPromptAppend).toMatch(/working on/); expect(cfg.claude.enabledPlugins).toEqual({ "superpowers@superpowers-marketplace": true }); expect(cfg.claude.additionalDirectories).toEqual(["/home/user/workspace/attachments"]);
});
it("v2 codex: validates and yields allow-all, the prompt, effort, live web search, the attachments dir and the fixed settings", () => {
  /* interactions allow-all; codex.model "gpt-5.5"; codex.configOverrides.model_reasoning_effort "medium"; codex.developerInstructions; codex.webSearchMode "live"; codex.additionalDirectories ["/home/user/workspace/attachments"]; codex.skipGitRepoCheck true; session.ttl 2_592_000_000; mcp.throng present */
});
it("v1 claude (today's throngx shape): still validates and yields interactions allow-all with permissionMode bypassPermissions", () => { /* also: log.warn called once with the legacy keys */ });
it("v1 shape with platform codex is rejected on agent.codex and the flat keys", () => { /* take v1claude, set platform codex, auth api_key → errors include "agent.codex" and "agent.system_prompt_append" */ });
it("a claude section sent to codex is rejected on agent.claude");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w throng-agent -- src/integration/contract.test.ts`
Expected: FAIL (fixtures missing).

- [ ] **Step 3: Write the three fixtures** exactly as specified. Pretty-printed, 2-space indent, trailing newline, keys in the order listed.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -w throng-agent -- src/integration/contract.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add throng-agent/fixtures throng-agent/src/integration/contract.test.ts
git commit -m "test(TX-307a): contract fixtures for the v2 agent block (claude, codex) and today's claude shape"
```

---

### Task 8: Documentation and changesets

**Files:**
- Modify: `docs/manifest.md`, `docs/development.md`, `README.md` (manifest example only if it shows the agent block)
- Create: `.changeset/tx-307a-agent-block-v2.md`

Content:
- `docs/manifest.md`: rewrite the manifest example around the v2 block (both engines shown); new section **`agent.interactions`** (the three modes, what allow-all does on each engine, the conflicts rejected); **`agent.claude`** (the table from design §5.3 plus the legacy flat shape marked *deprecated: accepted until one stable release after throngx ships v2; translates `permission_mode: bypassPermissions` into `interactions.mode: allow-all`*); **`agent.codex`** (the table from design §5.4, `model` required, the effort vocabulary, the fixed settings from §5.5); update the `agent.auth` section's Codex paragraph (Codex now also scrubs `CODEX_API_KEY` and refuses an on-disk `~/.codex` login; drop "Codex has no such extra variable"); note that `thinking`, `effort`, `output_format` sections now live under `agent.claude`.
- `docs/development.md` "Adding a new engine": step 2 gains "validate only your own `agent.<platform>` section from `AgentInput.section`; reject any `legacy` key; `interactions` arrives validated".
- Changeset, one file, three entries:

```md
---
"@throng/agent-core": minor
"throng-agent-claude": minor
"throng-agent-codex": minor
---
```

Body: the v2 `agent` block (shared `interactions`, engine-named section, strict keys); Claude legacy shape kept and deprecated, `bypassPermissions` → `allow-all`, `AskUserQuestion` disabled under allow-all; Codex parity list (allow-all, developer instructions, reasoning effort, web search, attachments, repo-less workspaces, 30-day thread TTL); Codex credential scrub/guard and the three new reserved env keys; **Breaking for adapter authors:** `EngineAdapter.validateAgent` now receives `AgentInput`.

- [ ] **Step 1: Write the docs and the changeset.**
- [ ] **Step 2: Verify** `npx changeset status` lists the three packages; `npm run build` green; grep `docs/manifest.md` for `permission_mode` appears only inside the `agent.claude` / legacy text.
- [ ] **Step 3: Commit**

```bash
git add docs/manifest.md docs/development.md README.md .changeset/tx-307a-agent-block-v2.md
git commit -m "docs(TX-307a): document the v2 agent block, codex settings and the legacy claude shape"
```

---

### Task 9: Whole-branch verification

- [ ] `npm ci && npm run build && npm run typecheck && npm test` from a clean tree: all green.
- [ ] `node scripts/pack-release.mjs --version 0.0.0-dev && node scripts/check-release-tarball.mjs dist-release/throng-agent.tgz` (or the `pack:release` / check scripts as `package.json` names them): passes, confirming nothing new was inlined.
- [ ] `git grep -n "classifyBootError" throng-agent-codex` returns nothing (design §5.7).
- [ ] `git grep -n "permission_mode" throng-agent-codex` returns nothing.
- [ ] Push the branch and mark the PR ready for review with the changeset summary as the description.
