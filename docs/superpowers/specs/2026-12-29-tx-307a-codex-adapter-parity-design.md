# TX-307 A: Codex adapter parity and the v2 `agent` block (design)

> Copied verbatim from `col/throngx` `docs/superpowers/specs/2026-12-29-tx-307a-codex-adapter-parity.md` (the TX-307 parent and sibling specs live there). This copy travels with the plan below.

**Status:** design for approval · **Repo:** `throng-agent` (core + both adapters) · **Parent:** [TX-307 audit](2026-12-29-tx-307-codex-feature-parity-audit.md) · **Brainstormed:** 2026-12-29

## 1. Intent

A manifest with `agent.platform: "codex"` boots a Codex agent that behaves like
the Claude one in every way a Throng task depends on: nothing inside the
sandbox ever asks for permission or blocks a write or a network call, the
Throng system prompt is delivered, the chosen model and effort are honoured,
MCP tools are callable, attachments are visible, a repo-less workspace starts,
web search is available, and a long multi-turn session keeps its thread.

Getting there exposed that the manifest's `agent` block has no cross-engine
contract: it is Claude's vocabulary, and the Codex adapter silently drops what
it does not recognise. So this design also restructures the `agent` block the
way the a2a-wrapper project structures its own config, which is what
throng-agent actually consumes: engine-neutral intent in shared keys, engine
parameters in an engine-named section, and unknown keys rejected rather than
ignored.

### Why now

Codex has been selectable in throngx since the multi-platform work (2026-07)
and has never completed a task. The audit (parent §1) traced every failure to
this translation step; the a2a-codex version already pinned has everything
needed on the other side.

## 2. Goals, non-goals, anti-goals

**Goals**

- A Codex task completes the normal Throng workflow: clone, edit, test, commit,
  push, open a PR, call the throng and Linear MCP servers, read an attachment,
  continue across turns.
- The `agent` block has one shape both engines follow, with the wrapper's
  `interactions` as the shared permission key and an engine-named section for
  the rest.
- Keys an adapter does not map are field errors at `/api/initialise`, never
  silent drops.
- Existing Claude manifests (the flat shape throngx sends today) keep working
  unchanged until throngx has moved to the new shape.
- The Codex billing-mode guarantee matches Claude's: the credential the manifest
  names is the one that is billed.

**Non-goals**

- Changing throngx. Emitting the new shape from throngx is spec D's manifest
  task; this design defines the contract it emits.
- Structured output, plugins, steering on Codex: wrapper or SDK limits (parent
  §2.2, Phase 2).
- ChatGPT-subscription auth (Phase 2.1).
- Bumping a2a-codex or a2a-claude (spec B). Everything here works on the pinned
  a2a-codex 2.1.0 and a2a-claude 1.1.0.
- A Codex boot integration test and the live soak (spec B).
- A legacy flat shape for Codex. Codex is unsupported until the whole TX-307
  set has shipped, so there is nothing to be compatible with.

**Anti-goals**

- A Codex adapter that "works" by setting Throng policy the manifest did not
  ask for. Policy (allow-all, web search on) is spelled out in the manifest by
  throngx; the adapter translates. The only values the adapter fixes itself are
  the ones that are properties of the sandbox, not of the task (§5.5).
- A Claude behaviour change beyond the one agreed: under allow-all Claude loses
  the `AskUserQuestion` tool (§5.3). Nothing else about a Claude task changes.

## 3. Constraints

- **a2a-codex 2.1.0** has `interactions.mode: "allow-all"`, `developerInstructions`,
  `additionalDirectories`, `skipGitRepoCheck`, `webSearchMode`, `session.ttl`,
  `configOverrides`, and no field for reasoning effort. Its `timeouts.prompt` is
  accepted but not applied. `session.ttl: 0` means *never reuse a thread*, the
  opposite of a2a-claude's meaning. (`a2a-codex/src/config/{types,defaults}.ts`,
  `src/codex/allow-all.ts`, README "Known Limitations".)
- **a2a-claude 1.1.0** `applyAllowAll` sets `permissionMode: "bypassPermissions"`,
  `dangerouslyAllowBypassPermissions: true`, and adds `AskUserQuestion` to
  `disallowedTools`. It refuses an explicit non-bypass `permissionMode`
  alongside allow-all (`a2a-claude/src/claude/allow-all.ts`).
- **Codex reasoning effort** reaches the CLI as the config override
  `model_reasoning_effort` (the Codex TypeScript SDK writes exactly
  `--config model_reasoning_effort="…"`). The vocabulary, from the `codex_sdk`
  registry throngx reads (0.21.3): `none, minimal, low, medium, high, xhigh, max, ultra`.
- **Codex credential precedence** inside a2a-codex: `CODEX_API_KEY`, then a
  saved login (`$CODEX_HOME/auth.json`, or a keyring when `config.toml` sets
  `cli_auth_credentials_store` to `keyring`/`auto`), then `OPENAI_API_KEY`
  passed as the SDK's `apiKey` (`src/codex/client-factory.ts fallbackApiKey`).
- **Core's boundary** today: `validate()` reads `agent.platform`, hands the whole
  raw input to `adapter.validateAgent`, and `task-run.ts` calls
  `buildAgentConfig(manifest, workingDirectory, extraDirs)` where `extraDirs`
  is the attachments dir when the manifest has attachments.
- **Stored manifests** (`Instance.agent_manifest` in throngx) are historical and
  are never rewritten; several LiveViews read `system_prompt_append` from them.
  Nothing here touches them.
- **E2B scrubs the environment**; everything the adapter needs comes from the
  manifest or code defaults, never from image `ENV`.

## 4. Approaches considered

**For the cross-engine contract**

1. *Keep Claude's names as the generic contract.* `permission_mode:
   bypassPermissions` means "no guard rails" on every engine; `system_prompt_append`
   means "operator instructions". Zero throngx change, but the names lie on
   Codex and nothing stops a Claude-only key reaching Codex unnoticed.
2. *Follow the a2a-wrapper split.* Shared keys for cross-engine intent
   (`interactions`), an engine-named section for engine parameters, unknown keys
   rejected. Mirrors the project throng-agent is built on, so its rules carry
   over for free. Costs a throngx change and a compatibility period for Claude.
3. *throngx emits per-platform flat keys.* Spreads engine knowledge into
   throngx's manifest builder with no structure to enforce it.

**Chosen: 2.** Discussed and picked on 2026-12-29.

**For the engine section's shape:** nested (`agent.codex: {…}`) or flat with
engine-named keys. **Chosen: nested**, because the section name is itself the
guard against sending one engine's keys to the other.

**For Claude under `interactions`:** translate now (and lose `AskUserQuestion`
under allow-all) or keep Claude on `permission_mode` until the alias period
ends. **Chosen: translate now.** Unattended tasks should decide for themselves;
Codex already does.

**For Codex web search:** leave the wrapper default (disabled) or have throngx
send `web_search_mode: "live"` for parity with Claude's built-in WebSearch.
**Chosen: throngx sends it, the adapter passes it through.** No adapter default.

## 5. Design

### 5.1 The v2 `agent` block

```jsonc
"agent": {
  "platform": "codex",                       // routes to the adapter (unchanged)
  "auth": { "type": "api_key", "token": "…" }, // unchanged
  "interactions": { "mode": "allow-all" },   // shared: auto | ask | allow-all
  "codex": {                                 // the engine section: exactly one, named after platform
    "model": "gpt-5.5",                      // required
    "model_reasoning_effort": "high",
    "developer_instructions": "…",
    "web_search_mode": "live",
    "sandbox_mode": "danger-full-access",    // optional; must agree with interactions
    "approval_policy": "never",              // optional; must agree with interactions
    "network_access_enabled": true,          // optional; must agree with interactions
    "additional_directories": ["…"]          // optional; merged with core's attachments dir
  }
}
```

```jsonc
"agent": {
  "platform": "claude",
  "auth": { "type": "oauth", "token": "…" },
  "interactions": { "mode": "allow-all" },
  "claude": {
    "model": "claude-opus-5",
    "effort": "medium",
    "thinking": { "type": "adaptive" },
    "system_prompt_append": "…",
    "plugins": [ { "name": "superpowers", "marketplace": "obra/superpowers-marketplace", "marketplace_id": "…", "ref": "…" } ],
    "custom_system_prompt": "…",             // optional, exclusive with system_prompt_append
    "allowed_tools": [], "disallowed_tools": [], "max_turns": 0,
    "output_format": { "type": "json_schema", "schema": {} },
    "permission_mode": "bypassPermissions"   // optional; must agree with interactions
  }
}
```

Rules:

- **Names** inside a section are the wrapper's field names in snake_case. Where
  the wrapper has no field, the engine's own config name is used
  (`model_reasoning_effort`).
- **Exactly one engine section**, and it is the one named by `platform`. A
  section for any other registered platform is a field error on that section
  (`agent.claude: does not belong to platform codex`). A missing section is a
  field error (`agent.codex: is required`), except in Claude legacy mode (§5.2).
- **Strict sections.** Any key inside the section the adapter does not map is a
  field error naming the key (`agent.codex.foo: is not a codex setting`). Any
  key at the `agent` level other than `platform`, `auth`, `interactions` and the
  engine section is a field error, except the Claude legacy keys in legacy mode.
- **`interactions`** is optional. Absent means the wrapper's own default
  (Claude `acceptEdits`, Codex `workspace-write` / `never`). throngx always
  sends `allow-all`.
- **`auth`** is unchanged: still tagged, still resolved by the adapter against
  its scheme table, still falls back to the environment when absent.

### 5.2 Validation ownership

`@throng/agent-core` validates what is shared, then hands the adapter its
section:

- `agent.platform` (as today).
- `agent.interactions`: an object whose `mode` is one of `auto`, `ask`,
  `allow-all`; the wrapper's `autoAnswer`, `timeoutMs`, `onTimeout` are accepted
  and passed through verbatim (they are core a2a-wrapper fields; Throng does not
  use them). Any other key is a field error.
- Engine-section presence and exclusivity (§5.1).
- Unknown `agent`-level keys (§5.1).

The `EngineAdapter` interface changes shape accordingly:

```ts
validateAgent(input: {
  platform: string;
  auth: unknown;                 // raw, resolved by the adapter as today
  interactions: InteractionsConfig | undefined;  // validated by core
  section: Record<string, unknown> | undefined;  // agent[platform]
  legacy: Record<string, unknown>;               // flat engine keys found at agent level (Claude only; empty otherwise)
}, env: Env): AgentResult<TAgent>;
```

Core strips `platform`, `auth`, `interactions` and the engine section from
`agent` and passes whatever remains as `legacy`. For Codex, a non-empty
`legacy` is a field error per key (there is no legacy Codex shape). For Claude
it is the input to legacy mode.

**Claude legacy mode.** When `agent.claude` is absent and `platform` is
`claude`, the adapter reads today's flat keys from `legacy` exactly as it does
now (`model`, `effort`, `thinking`, `permission_mode`, `system_prompt_append`,
`custom_system_prompt`, `allowed_tools`, `disallowed_tools`, `max_turns`,
`output_format`, `plugins`), logs one deprecation warning at validation naming
the keys, and translates `permission_mode: "bypassPermissions"` into
`interactions.mode: "allow-all"` when `interactions` is absent. If both are
present they must agree (`bypassPermissions` with `allow-all`; anything else
with `auto`), otherwise a field error on `agent.permission_mode`. When
`agent.claude` is present, every legacy key is a field error
(`agent.permission_mode: belongs in agent.claude`), so a half-migrated manifest
cannot be ambiguous. Legacy mode is removed one stable image release after
throngx ships the v2 shape; the removal is a one-line changeset entry.

### 5.3 Claude adapter mapping (v2 section)

Unchanged from today's `build.ts` except for the source of each key and the
permission translation:

| `agent.claude.*` | a2a-claude config |
| --- | --- |
| `model` | `claude.model` |
| `effort` | `claude.effort` (low/medium/high/xhigh/max) |
| `thinking` | `claude.thinking` (shapes as today) |
| `system_prompt_append` / `custom_system_prompt` | `claude.systemPromptAppend` / `claude.customSystemPrompt`; both set is a field error |
| `plugins` | `claude.marketplaces` + `claude.enabledPlugins` via `resolvePlugins` (unchanged) |
| `allowed_tools`, `disallowed_tools`, `max_turns`, `output_format` | as today |
| `permission_mode` | `claude.permissionMode` (+ `dangerouslyAllowBypassPermissions` for bypass), as today |
| *(shared)* `interactions` | `interactions` on the a2a-claude config, verbatim |

With `interactions.mode: "allow-all"` the wrapper's `applyAllowAll` sets bypass
permissions and removes `AskUserQuestion`. The adapter rejects at validation
what the wrapper would refuse at start: `permission_mode` present and not
`bypassPermissions` while `interactions.mode` is `allow-all`
(`agent.claude.permission_mode: must be bypassPermissions (or absent) under interactions.mode allow-all`).
`settingSources: ["project"]`, the agent card, the server block, and
`timeouts: { prompt: 0 }` stay as they are.

### 5.4 Codex adapter mapping (v2 section)

| `agent.codex.*` | Validation | a2a-codex config |
| --- | --- | --- |
| `model` | required, non-blank string | `codex.model` |
| `model_reasoning_effort` | optional; one of `none, minimal, low, medium, high, xhigh, max, ultra` | `codex.configOverrides.model_reasoning_effort` |
| `developer_instructions` | optional string; blank is dropped (Codex rejects a blank value) | `codex.developerInstructions` |
| `web_search_mode` | optional; `disabled` / `cached` / `live` | `codex.webSearchMode` |
| `sandbox_mode` | optional; `read-only` / `workspace-write` / `danger-full-access` | `codex.sandboxMode` |
| `approval_policy` | optional; `never` / `on-failure` | `codex.approvalPolicy` |
| `network_access_enabled` | optional boolean | `codex.networkAccessEnabled` |
| `additional_directories` | optional string array | `codex.additionalDirectories`, merged with core's attachments dir (§5.5) |
| *(shared)* `interactions` | by core | `interactions` on the a2a-codex config, verbatim |

Allow-all conflicts, rejected at validation with the wrapper's own expectations
in the message: `sandbox_mode` present and not `danger-full-access`;
`network_access_enabled: false`; `approval_policy` other than `never` /
`on-failure` cannot occur (enum). MCP servers need no per-server approval mode
in the manifest: a2a-codex's `applyAllowAll` sets `defaultToolsApprovalMode:
"approve"` on every server, which is what makes the throng and Linear servers
callable.

The wrapper's `configOverrides` is **not** exposed as a manifest key; the
adapter builds it internally for `model_reasoning_effort` only. Exposing a raw
pass-through would defeat the strict-section rule.

### 5.5 Settings the Codex adapter fixes itself

These are properties of a Throng sandbox, not of a task, so they are code
defaults rather than manifest keys (the same category as the Claude adapter's
`settingSources` and `timeouts.prompt: 0`):

| Setting | Value | Why |
| --- | --- | --- |
| `codex.skipGitRepoCheck` | `true` | The check protects a human from running in the wrong directory; Throng chooses the directory. Needed for repo-less manifests. |
| `session.ttl` | 30 days (`2_592_000_000` ms) | Multi-turn parity; a Throng session has its own lifetime. Not 0 (never reuse). |
| `session.cleanupInterval` | the wrapper default (5 min) | Fine with a long TTL. |
| `codex.additionalDirectories` | manifest list ∪ core's attachments dir, deduplicated | `buildAgentConfig` gains the third parameter the interface already declares. |
| `timeouts.prompt` | `0` | Not applied by 2.1.0, set anyway so a future wrapper that applies it matches Claude. |
| `agentCard`, `server` | as today | |

`codex.model: "auto"` is never reached because `model` is required.

### 5.6 Credential guarantee

Mirrors the Claude adapter's two mechanisms:

- `applyAuth(manifest.agent.auth, CODEX_AUTH_SCHEMES, ["CODEX_API_KEY"])`: the
  scheme stays `api_key → OPENAI_API_KEY`; `CODEX_API_KEY` is added as
  `alsoScrub` because a2a-codex prefers it. `RESERVED_ENV_KEYS` for codex gains
  `CODEX_API_KEY`, `CODEX_HOME`, `OPENAI_BASE_URL` so a project's env cannot
  redirect the account or the API host.
- `assertNoCodexCredentialOnDisk()`: a boot error when `$CODEX_HOME/auth.json`
  (default `~/.codex/auth.json`) exists, or `$CODEX_HOME/config.toml` sets
  `cli_auth_credentials_store` to `keyring` or `auto`. Either would outrank the
  injected key. Absent or unreadable files are fine. Runs in
  `injectCredentials`, before `applyAuth`, as Claude's settings guard does.

Fix the stale comment in `config/credentials.ts` and the "Codex has no such
extra variable" paragraph in `docs/manifest.md`.

### 5.7 Boot error classification

None added. With `model` required, nothing in a2a-codex's start-up touches the
Codex binary or the model (the binary is spawned lazily on the first turn and
`model: "auto"` is the only path that runs `codex debug models`), so a missing
binary or an unusable model surfaces as a failed first turn, not a boot error,
and `classifyBootError` would never see it. The image CI check in spec B is the
right place to catch a missing binary. The parent task list's 0.9 is withdrawn.

### 5.8 Errors and logging

- Every rejection is a `FieldError` with the full path
  (`agent.codex.model_reasoning_effort`) and a reason that names the accepted
  values, consistent with the existing style.
- The Codex `createA2AServer` log line gains `interactions`, `webSearchMode`
  and `modelReasoningEffort` alongside the sandbox/approval knobs it logs now.
  A first-turn failure such as a missing binary is the wrapper's to report; the
  adapter adds nothing.
- The Claude legacy-mode warning is logged once per initialise, listing the
  legacy keys seen, so the throngx migration can be confirmed from the agent log.
- No header, token or instruction text is ever logged (as today).

### 5.9 Documentation

`docs/manifest.md` is rewritten around the v2 block: the shared keys, one
subsection per engine section with its table, the Claude legacy shape marked
deprecated with its removal condition, and the Codex settings the adapter
fixes. `docs/development.md` "Adding a new engine" gains the section rule.
`CHANGELOG` via changeset, minor bump: new shape, deprecation, Codex parity.

### 5.10 Testing (unit, in this spec)

- Core: `interactions` shape and enum; section exclusivity and presence;
  unknown `agent`-level keys; the `legacy` split; Codex with legacy keys rejected.
- Claude adapter: v2 section round-trip equals today's config; legacy mode
  round-trip equals today's config plus `interactions: allow-all`; legacy +
  section conflict; `permission_mode` vs `interactions` agreement; warning logged.
- Codex adapter: each mapping; each enum; `model` required; blank
  `developer_instructions` dropped; allow-all conflicts; attachments dir merged
  and deduplicated; `skipGitRepoCheck`, TTL, `timeouts.prompt` fixed;
  `CODEX_API_KEY` scrubbed; on-disk credential guard (auth.json, keyring toml,
  absent, unreadable); unknown section key rejected.
- Contract fixtures: two JSON files checked in here first and copied verbatim
  into throngx by spec D, `fixtures/manifest-v2-claude.json` and
  `fixtures/manifest-v2-codex.json`. Each is the full `/api/initialise` body
  throngx will send for a typical task (repos, setup_commands, credentials,
  user_identity, mcp_servers, attachments, env, agent), with placeholder
  tokens. The Claude `agent` block is `platform`, `auth`, `interactions:
  allow-all`, and `claude: { model, effort, thinking, system_prompt_append,
  plugins }` with **no `permission_mode`**: `interactions` is the single
  permission statement in v2. The Codex block is `platform`, `auth`,
  `interactions: allow-all`, and `codex: { model, model_reasoning_effort,
  developer_instructions, web_search_mode: "live" }` with none of
  `sandbox_mode`, `approval_policy`, `network_access_enabled`,
  `additional_directories`. In both, the instructions field holds the rendered
  Throng system prompt; throngx's resolve step that rewrites the prompt with the
  instance id (`resolve.ex put_instance_id`) targets
  `agent.claude.system_prompt_append` or `agent.codex.developer_instructions`
  in v2. A registry/app test validates each fixture and asserts the resulting
  wrapper config. The boot-to-ready integration test is spec B.

### 5.11 Rollout

1. This spec ships in a throng-agent minor release. Claude tasks keep working
   via legacy mode; Codex is still unsupported in throngx.
2. Spec D switches throngx to the v2 shape for both platforms, pinned by the
   contract fixture from §5.10.
3. Spec B soaks Codex on a beta image.
4. One stable image release after step 2, legacy mode is removed.

## 6. Left to the builder

- File layout for the shared `interactions` validator in core and the exact
  `EngineAdapter` type names.
- Whether the Codex on-disk credential guard shares code with the Claude
  settings guard (a small `readOptionalJson`/toml helper) or stays separate.
- The exact deprecation warning wording.
- Test fixtures' shape, as long as the throngx contract fixture is one JSON
  file both repos can copy verbatim.

## 7. Calls made outside the conversation

Flagged for the reviewer: `codex.model` required; effort vocabulary taken from
the registry rather than a narrower set; `configOverrides` not exposed;
30-day TTL; `skipGitRepoCheck` always on; `timeouts.prompt: 0` set although
unapplied; on-disk credential guard refuses rather than warns; `interactions`
sub-keys beyond `mode` passed through verbatim; no boot error classifier (§5.7);
v2 Claude fixture drops `permission_mode` in favour of `interactions`; the
parent task list's 0.9 withdrawn.
