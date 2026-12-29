---
"@throng/agent-core": minor
"throng-agent-claude": minor
"throng-agent-codex": minor
---

Restructure the `agent` block around a shared `interactions` key and one engine-named section, and
bring the Codex adapter to parity with Claude: a `platform: "codex"` manifest now boots an agent with
no guard rails, the Throng system prompt, reasoning effort, web search, attachments and a long-lived
thread.

```jsonc
"agent": {
  "platform": "codex",
  "auth": { "type": "api_key", "token": "sk-…" },
  "interactions": { "mode": "allow-all" },   // shared: auto | ask | allow-all
  "codex": { "model": "gpt-5.5", "model_reasoning_effort": "high", "developer_instructions": "…" }
}
```

`@throng/agent-core` validates `platform`, `auth` and `interactions`, enforces exactly one engine
section — the one `platform` names — and hands the adapter `{ platform, auth, interactions, section,
legacy }`. Both sections are strict: an unknown key inside one, a section belonging to another engine,
or a stray `agent`-level key is a field-level `400` naming the path, because silently ignoring a key
boots an agent the caller does not think it asked for. An explicit `null` for `interactions` or a
section is a value of the wrong type, not an absent key.

**The flat claude shape is kept and deprecated.** When `agent.claude` is absent, the Claude adapter
still reads today's keys from `agent` itself, with one warning per initialise naming the keys that
should move; it is removed one stable image release after the control plane ships the v2 shape. Once a
section is present, a leftover flat key is an error, so a half-migrated manifest cannot be ambiguous.
One live behaviour change rides along: a flat `permission_mode: "bypassPermissions"` is now translated
into `interactions.mode: "allow-all"`, which runs the wrapper's allow-all path — so those runs also
lose the `AskUserQuestion` tool, and the model can no longer stall a turn waiting for a person who is
not there. Nothing else about those manifests changes: no other mode is translated (`plan` stays
`plan`), and an explicit `interactions` always wins; the only cross-check is that a `permission_mode`
other than `bypassPermissions` is rejected under `allow-all`.

**Codex parity.** `agent.codex` takes `model` (required), `model_reasoning_effort` (Codex's own
`none…ultra` vocabulary, matched case-sensitively and mapped onto `configOverrides`, the one setting
Codex exposes only through its config file), `developer_instructions`, `web_search_mode`,
`sandbox_mode`, `approval_policy`, `network_access_enabled` and `additional_directories` — the last
merged with the attachments directory and deduplicated. `interactions` reaches a2a-codex verbatim, so
`allow-all` opens the sandbox and the network and pre-approves every MCP server's tools, which is what
makes the throng and Linear tools callable at all; a `sandbox_mode` or `network_access_enabled` that
contradicts the mode is a `400` at validation rather than the boot failure the wrapper would raise
after `/api/initialise` had already answered `202`. The adapter fixes what is a property of the
sandbox rather than the task: `skipGitRepoCheck: true` (so a repo-less workspace boots),
`session.ttl` of 30 days (so a task paused overnight resumes the same thread instead of silently
forgetting its run) and `timeouts.prompt: 0`.

**Codex billing guarantee.** `CODEX_API_KEY` is now scrubbed from the environment unconditionally —
a2a-codex prefers it over the injected `OPENAI_API_KEY` and the manifest never accepts it as input —
and boot refuses outright when a login sits on disk where no scrub can reach it: `$CODEX_HOME/auth.json`
exists, or `$CODEX_HOME/config.toml` parks the login in a keyring. `RESERVED_ENV_KEYS` gains
`CODEX_API_KEY`, `CODEX_HOME` and `OPENAI_BASE_URL`, so a project's `env` or `secrets` cannot redirect
the account or the API host.

**Breaking for adapter authors:** `EngineAdapter.validateAgent` now receives `AgentInput` instead of
the raw manifest it used to read `agent` out of itself. An adapter reads its own `input.section`,
rejects every key in `input.legacy`, and gets `input.interactions` already validated.
