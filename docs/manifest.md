# Manifest reference

The full reference for the JSON manifest that `POST /api/initialise` and `POST /api/prepare` take. For running throng-agent, see the [README](../README.md).

## Initialisation

`POST /api/initialise` takes a JSON manifest that specifies:
- A list of repositories the agent can access
- A list of setup commands to configure the environment
- Credentials: either a control-plane endpoint to fetch short-lived GitHub tokens from, or a static token
- Agent configuration:
  - Platform type (claude, codex)
  - Auth (a tagged credential — API key or, for claude, an OAuth token)
  - Whether anybody is ever asked to approve what the agent does
  - An engine section — the model, the prompt and everything else specific to
    the platform selected

### Manifest Example

```jsonc
{
  "repos": [
    { "url": "https://github.com/acme/app", "ref": "main", "dest": "app", "primary": true }
  ],
  "setup_commands": ["npm install"],
  "credentials": {                    // pull mode: where to fetch GitHub tokens
    "url": "https://control-plane.example",
    "token": "…"                      // task-scoped identity
  },
  "github_token": "ghp_…",            // static; wins over `credentials`
  "user_identity": {                  // optional — the identity commits are made under
    "name": "Throng Bot",
    "email": "bot@throng.dev"
  },
  "mcp_servers": {                    // optional — remote MCP servers the agent may call
    "throng": {
      "type": "http",                 // Streamable HTTP is the only transport accepted
      "url": "https://control-plane.example/orgs/<uuid>/mcp",
      "headers": { "Authorization": "Bearer …" }
    },
    "linear": {                       // third-party server, credential fetched per request
      "type": "http",
      "url": "https://mcp.linear.app/mcp",
      "proxy": {
        "server_id": "<uuid>",        // sent back to the credentials endpoint
        "credentials_url": "https://control-plane.example/mcp-credentials"
      }
    }
  },
  "agent": {
    "platform": "claude",             // required — selects the engine adapter (claude | codex)
    "auth": {                         // the one credential; see below
      "type": "oauth",                // claude: api_key | oauth — codex: api_key
      "token": "sk-ant-oat01-…"
    },
    "interactions": { "mode": "allow-all" },  // shared by every engine; see below
    "claude": {                       // the engine section, named after `platform`
      "model": "claude-opus-5",
      "effort": "medium",
      "thinking": { "type": "adaptive" },
      "system_prompt_append": "…",
      "plugins": [
        { "name": "superpowers", "marketplace": "obra/superpowers-marketplace", "ref": "main" }
      ]
    }
  }
}
```

Everything outside `agent` is engine-independent. The same task on Codex differs
only in the `agent` block:

```jsonc
"agent": {
  "platform": "codex",
  "auth": { "type": "api_key", "token": "sk-…" },
  "interactions": { "mode": "allow-all" },
  "codex": {
    "model": "gpt-5.5",
    "model_reasoning_effort": "high",
    "developer_instructions": "…",
    "web_search_mode": "live"
  }
}
```

Both blocks are checked in as contract fixtures —
[`manifest-v2-claude.json`](../throng-agent/fixtures/manifest-v2-claude.json) and
[`manifest-v2-codex.json`](../throng-agent/fixtures/manifest-v2-codex.json) are
complete `/api/initialise` bodies in the shape the Throng control plane sends,
validated by the test suite, so a drift between the two sides fails here first.

### The `agent` block

Four keys, and only four: `platform`, `auth`, `interactions`, and one engine
section named after the platform. Everything engine-specific lives inside that
section, so the shared keys mean the same thing on every engine and the strict
rules below can tell a misspelling from a key that belongs somewhere else.

- **`platform`** (required) selects the adapter: `claude` or `codex`.
- **`auth`** (optional) is the engine credential — see below.
- **`interactions`** (optional) is the one permission setting both engines share.
- **The engine section** is `agent.claude` under `platform: "claude"` and
  `agent.codex` under `platform: "codex"`. It is required for codex
  (`agent.codex: is required`); for claude it is optional only because the
  deprecated flat shape is still read when it is absent.

Nothing is ignored. A key that is not understood is a field-level `400`, because
silently dropping one boots an agent the caller does not think it asked for:

- An unknown key inside a section names itself —
  `agent.codex.foo: is not a codex setting`.
- A section belonging to another engine is rejected rather than skipped —
  `agent.claude: does not belong to platform codex`.
- An `agent`-level key that is none of the four is rejected too —
  `agent.model: codex settings belong in agent.codex` — except for the Claude
  legacy keys in legacy mode.
- `auth` and `interactions` are agent-level only. Writing either inside a
  section is an unknown-key error, not a second place to set it.
- An explicit `null` for `interactions` or for a section is a present value of
  the wrong type (`must be an object`), never read as absent.

### `agent.auth`

The single credential the engine runs under, tagged with its own type:

```jsonc
"auth": { "type": "oauth", "token": "sk-ant-oat01-…" }
```

| `type` | Engines | Becomes | Billing |
| --- | --- | --- | --- |
| `api_key` | claude, codex | `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | API credits |
| `oauth` | claude | `CLAUDE_CODE_OAUTH_TOKEN` | the token owner's Claude Code subscription |

`oauth` takes the kind of token `claude setup-token` mints. An engine rejects a
`type` it does not accept — `codex` with `oauth` is a `400` on `agent.auth.type`.
Both fields are required and `token` must be non-blank; there is no coercion of a
blank token to "absent", because silently switching billing mode is exactly the
failure this shape exists to prevent. An invalid `auth` block is a `400` and
never falls back to the environment — a caller who stated an intent and got it
wrong sees the error, rather than a different billing mode being silently
substituted underneath them. The token is trimmed before use, on both the
manifest and the env-fallback path below, so a copy-pasted trailing newline
never reaches the SDK's environment.

`auth` may be omitted, in which case the credential falls back to the
environment: `CLAUDE_CODE_OAUTH_TOKEN` then `ANTHROPIC_API_KEY` for claude,
`OPENAI_API_KEY` for codex. OAuth is checked first — a sandbox carrying both is
already an odd configuration, and exporting an OAuth token is an unambiguous
request for subscription billing. As with the other env fallbacks, this is a
standalone-`docker run` convenience: under E2B the runtime is resumed with a
scrubbed environment. If `auth` is omitted and nothing is set in the environment
either, that is not an error: boot proceeds, and the run logs a warning that
requests will fail unless another auth path is configured.

**For claude, selecting a type clears the others.** The Agent SDK reads its
credential off the process environment and the A2A wrappers hand it a copy of
`process.env`, so an `ANTHROPIC_API_KEY` that is merely ambient in the sandbox —
baked into the image, passed with a host `-e`, left by an earlier configuration
— would reach Claude Code even though the manifest asked for OAuth, and the run
would silently bill API credits. Whichever type is selected, `ANTHROPIC_API_KEY`,
`ANTHROPIC_AUTH_TOKEN` and `CLAUDE_CODE_OAUTH_TOKEN` are all removed from the
environment before the winner is set, so the billing mode is a guarantee rather
than a bet on the engine's internal precedence. When nothing is resolved at all
— no `auth` block and nothing set in the environment — the scheme variables are
left untouched: none of them held a non-blank value, so none of them are
cleared, and an ambient `ANTHROPIC_API_KEY` survives. `ANTHROPIC_AUTH_TOKEN` is
the exception: it is never a legitimate credential source, so it is scrubbed
regardless of whether a type was selected.

**For codex the same guarantee has three parts.** `api_key → OPENAI_API_KEY` is
the only scheme, and it behaves exactly as claude's does: cleared and re-set when
a credential resolves, left untouched when none does. `CODEX_API_KEY` is the
counterpart of `ANTHROPIC_AUTH_TOKEN` — the manifest never accepts it as input
and a2a-codex prefers it over `OPENAI_API_KEY`, so it is deleted unconditionally,
including on the path where nothing resolves at all. And a login **on disk**
outranks both, which no environment scrub can reach, so boot refuses outright
when it finds one: `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`) exists,
or `$CODEX_HOME/config.toml` sets `cli_auth_credentials_store` to `keyring` or
`auto`. It refuses rather than warns, because the point of the manifest naming a
credential is that it is the one billed, and a warning nobody reads until the
invoice arrives does not deliver that. A blank or whitespace `CODEX_HOME` counts
as unset, matching the CLI's own rule, and an absent or unreadable `config.toml`
is fine — a missed check costs less than refusing to boot over a file Codex
itself tolerates. `CODEX_API_KEY`, `CODEX_HOME` and `OPENAI_BASE_URL` are also
reserved, alongside the Anthropic variables, so a project's `env` or `secrets`
cannot set them and redirect either the account or the API host.

Before any of that runs, a `~/.claude/settings.json` that *mentions*
`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKEN` in its
`env` block is a hard boot error, checking key presence rather than truthiness —
a settings `env` block replaces the inherited variable rather than merging with
it, so even `{ "ANTHROPIC_API_KEY": "" }` would erase the credential about to be
set and read to Claude Code as unset, letting it fall through to the next rung
of its own precedence exactly as a deleted variable would. A top-level
`apiKeyHelper` is rejected too — checked by truthiness, so `""` passes — because
it outranks `CLAUDE_CODE_OAUTH_TOKEN` in Claude Code's own precedence and
survives the scrub above, since it isn't an environment variable at all.

`agent.api_key` was the previous form and is **gone**, not deprecated.
`resolveAuth` branches only on `agent.auth`, so a manifest still sending
`api_key` has it neither read nor rejected — it is ignored entirely. The
credential still falls through to the environment, then to none, exactly as if
`auth` were absent: nothing fails, and boot proceeds with the same warning
described above. That fallback is the hazard, not a safety net: under a
`docker run` carrying an ambient `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`,
a stale `api_key` manifest resolves a credential from whichever variable is set
— potentially in a different billing mode than the one the stale field named —
with nothing to flag that the field was ignored. Update any manifest still using
it.

### `agent.interactions`

Optional, and shared by every engine: whether a person is ever asked to approve
what the agent is about to do. Omit it and each wrapper keeps its own native
behaviour (claude `acceptEdits`, codex `workspace-write` with approvals
`never`). Throng's control plane always sends `allow-all`.

| `mode` | What it means |
| --- | --- |
| `auto` | Nobody is asked, and the engine's own permission configuration decides what happens — `agent.claude.permission_mode`, or the Codex sandbox keys. This is the default when the block is absent. |
| `ask` | An approval no rule answers is published to the A2A client as `input-required` and the task waits for a reply. Codex has no interaction flow of its own (`codex exec` never asks anybody), so it runs `ask` as `auto` and says so at start-up rather than refusing the config. |
| `allow-all` | Nobody is asked and everything is accepted. The wrapper translates this into its engine's no-permission configuration. For containers and VMs only — which is what a Throng sandbox is. |

What `allow-all` actually becomes:

- **claude** — `permissionMode: "bypassPermissions"` with
  `dangerouslyAllowBypassPermissions`, and `AskUserQuestion` added to
  `disallowedTools`, so the model cannot stall a turn waiting for a person who
  is not there.
- **codex** — `sandboxMode: "danger-full-access"`, `approvalPolicy: "never"`,
  `networkAccessEnabled: true`, and `defaultToolsApprovalMode: "approve"` on
  every MCP server that does not set one. That last part is what makes the
  throng and Linear tools callable at all: under `never` Codex cannot prompt for
  approval, so an unapproved MCP tool call simply fails.

A setting that contradicts the mode — in an engine section, or in the
`interactions` block itself — is rejected **at validation**. The wrapper would
refuse the same combination at start-up, which is a boot failure after
`/api/initialise` has already answered `202`, where this is a field-level `400`
the caller can act on:

- `agent.claude.permission_mode` present and not `bypassPermissions`.
- `agent.codex.sandbox_mode` present and not `danger-full-access`.
- `agent.codex.network_access_enabled: false`.
- `agent.interactions.autoAnswer[<i>].answer` with `decline: true`: neither
  engine can ask anybody under `allow-all`, so a rule that denies could never
  be honoured. Keep a tool out with the engine's own deny list
  (`agent.claude.disallowed_tools`) instead.

The wrapper checks the settings Throng wrote against the mode, so a value the
caller chose is a contradiction even when it happens to equal the wrapper's own
default (`acceptEdits`, `workspace-write`, `networkAccessEnabled: false`).

`ask` has one contradiction of its own, and this side is the only thing that
catches it: `agent.claude.permission_mode: "bypassPermissions"` under
`interactions.mode: "ask"` is a `400` here, because nothing downstream would
refuse it — the wrapper's allow-all translation never runs for `ask` — and a
caller who asked to be consulted would get an agent that bypasses every
permission instead. `auto` is deliberately left alone: it means "nobody is
asked, the engine's own permission configuration decides", so any
`permission_mode` is coherent with it.

`agent.codex.approval_policy` needs no such rule: the wrapper accepts both its
values under allow-all, and neither means anything else anyway (see below).

The rest of the block belongs to the A2A wrapper, is checked for shape here and
passed through verbatim: `timeoutMs` and `authTimeoutMs` (positive numbers; how
long an unanswered interaction waits in `ask` mode), `onTimeout` (`fail` or
`deny`) and `autoAnswer` (a list of rules that answer without a person). Throng
sets none of them. Any other key is
`agent.interactions.<key>: is not an interactions setting`.

Each `autoAnswer` rule is `{ "match": { … }, "answer": { … } }`, where `answer`
sets exactly one of `kind`, `optionId` and `decline`. That much is structure, so
this side checks it: a rule that is not an object with both parts is
`agent.interactions.autoAnswer[<i>]: must be an object with match and answer`,
and an answer setting none or several of the three is
`agent.interactions.autoAnswer[<i>].answer: must set exactly one of kind,
optionId, decline` — both of them things the wrapper would otherwise throw over
while the server was already starting.

Nothing else about a rule is read here. The keys inside `match` (`kind`, `risk`,
`tool`, `action`, `mcpServer`, `mcpTool`) and the *values* of an answer — which
`kind` or `optionId` the engine offers, and whether it counts as an approval —
are the wrapper's own vocabulary, forwarded unread. The one exception is the
bullet above: under `allow-all`, `answer.decline: true` is refused here, because
that much needs no vocabulary to recognise.

### `agent.claude`

Every Claude-specific setting, all optional:

| Key | Accepted | a2a-claude config |
| --- | --- | --- |
| `model` | string | `claude.model` |
| `effort` | `low` / `medium` / `high` / `xhigh` / `max` | `claude.effort` |
| `thinking` | object, see below | `claude.thinking` |
| `permission_mode` | `acceptEdits` / `dontAsk` / `plan` / `bypassPermissions` | `claude.permissionMode`, plus `dangerouslyAllowBypassPermissions` for `bypassPermissions` |
| `system_prompt_append` | string; exclusive with `custom_system_prompt` | `claude.systemPromptAppend` |
| `custom_system_prompt` | string; exclusive with `system_prompt_append` | `claude.customSystemPrompt` |
| `allowed_tools` / `disallowed_tools` | list of tool names | `claude.allowedTools` / `claude.disallowedTools` |
| `max_turns` | number | `claude.maxTurns` |
| `output_format` | object, see below | `claude.outputFormat` |
| `plugins` | list of marketplace plugins, see below | `claude.marketplaces` + `claude.enabledPlugins` |

The two system-prompt keys are mutually exclusive in the SDK — one appends to the
built-in prompt, the other replaces it — so sending both is a `400` rather than a
coin toss. Every key in the table is validated at initialise: the enums and
object shapes above, and the plain types of the rest — `system_prompt_append`
and `custom_system_prompt` must be strings, `allowed_tools` and
`disallowed_tools` lists of strings, `max_turns` a number. Nothing is forwarded
on trust, because the config builder attaches each key only when it already has
the right type: a wrong-typed value would otherwise be dropped silently, and a
`disallowed_tools: "Bash"` would boot an agent with no deny list rather than
the one it asked for. Value *ranges* are the SDK's to judge, not this side's. A
key the table does not list is `agent.claude.<key>: is not a claude setting`.

Each `plugins` entry is `{ "name", "marketplace", "marketplace_id"?, "ref"? }`,
where `marketplace` is `"owner/repo"` or an `https://` git URL and the SDK
installs the plugin itself. Pre-installed directories (`path`) and commit pins
(`sha`) are rejected — the wrapper has a field for neither — and a marketplace
with no `ref` is reported at boot as unpinned, since what it installs can change
between runs.

What is *not* a manifest key, because it is a property of a Throng sandbox rather
than of a task: `settingSources: ["project"]`, which loads the working
directory's `CLAUDE.md` and committed `.claude/settings.json` while keeping the
host's `~/.claude` out, and `timeouts.prompt: 0`, which removes the wrapper's
ten-minute bound on a turn.

#### `thinking` and `effort` (claude)

- **`thinking`** is optional. It controls extended thinking on the Claude
  model. It takes one of three shapes:
  - `{ "type": "adaptive" }`
  - `{ "type": "disabled" }`
  - `{ "type": "enabled", "budget_tokens": 4096 }` — the legacy
    extended-thinking shape (`budget_tokens` must be an integer `>= 1024`).
    Current models (Opus 4.7/4.8, Sonnet 5, Fable 5) reject this form; they
    use `adaptive` together with `effort` instead.
- **`effort`** is optional and sets the reasoning effort level: one of
  `low`, `medium`, `high`, `xhigh`, `max`.

#### `output_format` (claude)

Optional. Constrains the model's turn output to a JSON Schema. Omit it and the
agent returns freeform text, which is the default.

```jsonc
"output_format": {
  "type": "json_schema",   // the only type the SDK supports
  "schema": { /* any JSON Schema object */ }
}
```

Throng validates the wrapper shape only — that `type` is `json_schema` and that
`schema` is an object. The schema body is forwarded to the SDK **verbatim**; it
is never inspected or key-transformed, so JSON Schema's own vocabulary
(`additionalProperties`, `patternProperties`, …) survives intact. A schema that
is not valid JSON Schema is reported by the SDK at turn time, not at initialise.

Two consequences worth knowing before you enable it:

- **The structured result is an additional part, not a replacement.** On success
  the parsed object is published as an `application/json` data part on the
  `response` artifact, and the text part is still published alongside it, first —
  text-only clients are unaffected. The data part is only added when the result
  is a JSON **object**: a schema whose top level is an array or a scalar produces
  no data part, and such a result reaches clients through the text part alone.
- **An unsatisfiable schema fails the turn.** The SDK retries when output does
  not match, and on exhaustion the turn fails with *"Structured output retries
  exhausted."* It does not fall back to freeform text. A schema that no output
  can satisfy — for example one whose `required` names a property that
  `properties` never declares while `additionalProperties` is `false` — fails
  every turn. That message usually means a schema bug, but not always: the SDK
  reports the same exhaustion when structured output is retracted by a model
  fallback, so rule out the schema before concluding the model is at fault.

#### The flat claude shape (deprecated)

Before the engine section existed, the keys in the table above sat directly on
`agent`. That shape still works, unchanged, and is what
[`manifest-v1-claude.json`](../throng-agent/fixtures/manifest-v1-claude.json)
pins:

```jsonc
"agent": {
  "platform": "claude",
  "auth": { "type": "api_key", "token": "sk-…" },
  "model": "claude-opus-5",            // deprecated: belongs in agent.claude
  "permission_mode": "bypassPermissions"
}
```

It applies only when `agent.claude` is **absent**; once a section is present,
every leftover flat key is a `400` (`agent.model: belongs in agent.claude`), so a
half-migrated manifest can never be ambiguous about which half was read. The
keys and the values are the section's, the error paths differ
(`agent.permission_mode` rather than `agent.claude.permission_mode`), one
warning per initialise names the keys that should move, and the resulting config
is the same but for the one translation below. It is removed one stable image
release after the Throng control plane ships the v2 shape.

There is one behavioural difference. A flat `permission_mode: "bypassPermissions"`
is translated into `interactions.mode: "allow-all"`. The flat shape predates
`interactions`, so bypass was the only way it could say "nobody is asked
anything", and translating it is what runs the wrapper's allow-all path for those
callers — including, now, disabling `AskUserQuestion`. No other permission mode
is translated: `plan` stays `plan`, with no `interactions` set at all.

An explicit `interactions` always wins, and suppresses the translation — the
caller said what it meant. The only cross-check is the allow-all conflict above:
under `interactions.mode: "allow-all"`, a `permission_mode` that is present and
not `bypassPermissions` is a `400` on `agent.permission_mode`.

### `agent.codex`

Required under `platform: "codex"`, and the only place Codex settings may be
written — there is no flat shape for codex, so a key at `agent` level is
`agent.<key>: codex settings belong in agent.codex` rather than something read
out of habit from the Claude shape.

| Key | Accepted | a2a-codex config |
| --- | --- | --- |
| `model` | **required**, non-blank string | `codex.model` |
| `model_reasoning_effort` | `none` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max` / `ultra` | `codex.configOverrides.model_reasoning_effort` |
| `developer_instructions` | string; trimmed, and a blank one dropped | `codex.developerInstructions` |
| `web_search_mode` | `disabled` / `cached` / `live` | `codex.webSearchMode` |
| `sandbox_mode` | `read-only` / `workspace-write` / `danger-full-access` | `codex.sandboxMode` |
| `approval_policy` | `never` / `on-failure` — both run as `never`, see below | `codex.approvalPolicy` |
| `network_access_enabled` | boolean | `codex.networkAccessEnabled` |
| `additional_directories` | list of non-empty strings | `codex.additionalDirectories`, merged with the attachments directory |

`model` is the one required key: the caller always names the model it is paying
for, so a missing one is a bug rather than a request for whatever default the
engine would pick. The effort vocabulary is Codex's own and is matched
**case-sensitively, with no normalisation** — `"High"` is a `400`, not a
spelling quietly fixed up — and it is the one setting Codex exposes only through
its config file, which is why the adapter synthesises `configOverrides` for it.
`configOverrides` itself is not a manifest key: a raw pass-through would defeat
the point of a strict section. A blank `developer_instructions` is dropped
rather than sent, because Codex refuses an empty one. `additional_directories`
is merged with the directory the manifest's `attachments` are downloaded into,
deduplicated, so a manifest that already names that path does not grant it
twice. Anything else is `agent.codex.<key>: is not a codex setting`.

`approval_policy` deserves one warning: **neither value changes anything.**
a2a-codex builds every turn's thread with `approvalPolicy: "never"`, coercing
`on-failure` to it — `codex exec` has always run `on-failure` that way, and the
wrapper's own type calls the value deprecated for exactly that reason. This is
not an allow-all effect: a task with `interactions.mode: "auto"` and
`approval_policy: "on-failure"` gets a `200` and still never escalates a failed
command, because there is nobody in a Throng sandbox to escalate to. The value
that would escalate, Codex's `on-request`, asks a person, so the wrapper refuses
it at start-up and the manifest does not accept it; `untrusted` is refused for a
different reason — the Codex CLI dropped it.

The rest is fixed by the adapter, because these are properties of a Throng
sandbox rather than of a task:

| Setting | Value | Why |
| --- | --- | --- |
| `codex.skipGitRepoCheck` | `true` | The check exists to stop a human running Codex in the wrong directory; here Throng chooses the directory, and a manifest with no repos gives it a plain one Codex would otherwise refuse to start in. |
| `session.ttl` | 30 days | A context's Codex thread is the task's memory of its own run, and a Throng task can sit paused overnight. At the wrapper's one-hour default the next message would silently open a fresh thread, having forgotten everything. |
| `timeouts.prompt` | `0` | A turn has no useful upper bound — a long build or a deep refactor can run for hours. a2a-codex 2.3.0 does not apply this timeout, but it is pinned anyway so a later version that does cannot cut a turn short on an upgrade. |
| `agentCard`, `server` | the same on both engines | One `software-development` skill on the card (A2A v1.0 requires at least one and the wrapper declares none), and a bind on `0.0.0.0` that a container's `HOSTNAME`/`PORT` cannot perturb. |

### `credentials`, `github_token` and `user_identity`

- **`credentials`** is how the agent gets GitHub tokens in production. `git` uses
  a credential helper and `gh` is wrapped by a shim; both call `throng-creds`,
  which POSTs to `url` — the complete endpoint, used verbatim — with `token` as
  its bearer identity and gets back a short-lived, repo-scoped installation
  token. The path lives control-plane-side, so an API version bump needs no
  change to the sandbox image. Nothing
  is cached beyond its expiry, and no GitHub credential is ever placed in the
  process environment — an environment is fixed at `execve()`, so a token put
  there at boot could never be refreshed, which is what broke long-running and
  paused tasks. `url` must start with `https://` and must not end in a trailing
  slash (it is sent exactly as given, and a trailing slash is a different route);
  both are rejected at validation as `credentials.url`.
- **`github_token`** is a literal token, and **takes precedence over
  `credentials`** when both are present. It exists so the image can be run
  standalone, without the Throng platform. It is honoured inside `throng-creds`
  rather than by a separate code path, so a standalone run exercises the same
  wiring production uses. It falls back to the `GITHUB_TOKEN` env var, and a
  blank string counts as absent.
- **`user_identity`** is optional, as are both of its fields. `name` and `email`
  become the commit identity, exported as `GIT_{AUTHOR,COMMITTER}_{NAME,EMAIL}`
  for every command the agent runs. Without an identity from some source git
  refuses to commit at all ("Author identity unknown"), and an agent will
  improvise one. The field names mirror git's own `[user]` config section —
  `name` rather than `username` deliberately, since in GitHub's vocabulary a
  username is the account handle (`octocat`), not a display name. It is an
  initialise-only field: `/api/prepare` rejects it, for the reasons in
  *Preparing a workspace* below.

Credentials and identity are independent: a commit identity is a git concept,
unrelated to which token pushes the work, so a manifest may carry either, both,
or neither.

### `mcp_servers`

Optional, and initialise-only. Each entry is a remote MCP server given to the
agent as a tool source, keyed by the server name the engine registers it
under. `type` must be `"http"` — Streamable HTTP is the only transport
accepted, since a `stdio` entry would turn a manifest field into a command
this process spawns — and `url` must start with `https://`, since `headers`
carries a live bearer credential. Header values must be strings, checked at
validation so a malformed one is a `400` at boot rather than a `401` at the
first tool call.

Absent means no MCP servers (a local Throng in development has no host to
point at). The block reaches the engine as the SDK's own `mcp` config and is
attached only when non-empty, so it never displaces the wrapper's reserved
`a2a-subagents` key.

Headers on a plain entry arrive already resolved, are handed straight to the
SDK, and are never logged.

#### `proxy`

An entry with a `proxy` block is a third-party server whose credential is
short-lived and must not sit in the manifest. Instead of the real URL, the
engine is given `http://127.0.0.1:<port>/mcp/<name>`, served by a proxy inside
the sandbox that forwards each request upstream with a current credential.
Nothing is configured on the engine's side; it just sees a loopback server.

- `server_id` (required) identifies the server to the control plane.
- `credentials_url` (optional, `https://`) is the endpoint the proxy asks for
  credentials. It is authenticated with the top-level `credentials.token`, so
  it needs a `credentials` block.
- Without `credentials_url`, the proxy uses the entry's inline `headers`
  unchanged. This is the development mode: a static header, no endpoint.
- An entry with neither is rejected at boot as `mcp_servers.<name>.proxy`.

The credentials endpoint contract: the proxy POSTs to `credentials_url` with
`Authorization: Bearer <credentials.token>` and a JSON body of
`{ "server": "<name>", "server_id": "<id>", "url": "<upstream url>" }`. A `200`
answers `{ "headers": { … }, "expires_at": "<ISO 8601>" }`. Throng always sets
`expires_at`, never more than 300 seconds from now. Failures answer
`{ "message": "…" }` with `400`, `403`, `409` or `503`; the proxy surfaces them to
the engine as a JSON-RPC error carrying the `message` (so it must be safe for
the model to read); header values are never logged.

The proxy caches a credential until shortly before `expires_at`, and
re-checks at least every 300 seconds, so a revoked server stops working
promptly. A `401` from the upstream triggers one refetch and one retry of the
request; if the retry is rejected too, the engine gets a JSON-RPC credential
error (status `502`, code `-32001`) rather than the `401`, so it never tries
OAuth discovery against the loopback. A request body over 16 MiB is answered
with `413`. A proxy that cannot start fails the boot at step `mcp`.

`/api/prepare` **rejects** `mcp_servers`, `proxy` entries included, with a `400`, exactly as it
rejects `agent` and `user_identity`: a snapshot is shared by every task in a
project, so it may carry no per-task credential.

`repos[].token` is still accepted but ignored. `throng-creds` scopes every
request to the repo git is talking to, which a static per-repo token cannot.

Whichever mode is in play, `/api/initialise` — and `/api/prepare` — writes what
the helper needs to `$HOME/.throng/config.json` (mode `0600`, in a `0700`
directory) and the credential cache lives in `$HOME/.throng/cache`. Repos are
cloned into `$HOME/workspace`. `/api/prepare` deletes both `$HOME/.throng` paths
again before it finishes, since what it leaves on disk is captured into an image
every task in the project boots from; see *Preparing a workspace* below.

`$HOME` because the sandbox runs unprivileged: the same image runs as root under
`docker run` but as `uid 1000` under E2B, where `/run` (the original location) is
root-owned and unwritable, `/workspace` cannot be created at all, and `/dev/shm`
(the intermediate one) is world-writable. `$HOME` needs no privilege and its
parent is owned by the user, so nothing can squat the directory. The trade is
that it is disk-backed, so the identity token does land on a persisted layer —
accepted, because E2B snapshots memory on pause anyway and the design already
assumes the agent can read that token.

`HOME` itself must be set, and both the runtime and the bash helper read that
variable and nothing else — deliberately, since Node's `os.homedir()` falls back
to the passwd entry and bash's `$HOME` does not, and a disagreement would leave
the runtime writing a file the helper never looks at. An unset `HOME` is a hard
error rather than a fallback.

All three paths can be overridden: `THRONG_CONFIG`, `THRONG_CREDS_CACHE` and
`WORKSPACE_DIR`. Note that under E2B these are overrides only, not a delivery
mechanism — the runtime process there is captured in the template snapshot and is
resumed with a scrubbed environment that carries neither the image's `ENV` nor
the template's `setEnvs`. Anything the runtime must have comes from a code
default, from `/api/initialise`, or from a file.

## Preparing a workspace (project snapshots)

`POST /api/prepare` warms a sandbox's workspace without initialising an agent, so
the sandbox can be snapshotted and every later task booted from the result with
its repositories, toolchains and dependency caches already on disk.

```jsonc
{
  "repos": [
    { "url": "https://github.com/acme/app", "ref": "main", "dest": "app", "primary": true }
  ],
  "setup_commands": ["npm install"],
  "credentials": { "url": "https://…/api/credentials", "token": "…" }
}
```

It takes the workspace half of the initialise manifest — `repos`,
`setup_commands`, and `credentials` or `github_token` — and **rejects** `agent`,
`user_identity` and `mcp_servers` with a `400`. A snapshot is shared by every task in the
project and is stored by the sandbox provider, so no agent configuration, no LLM
credential and no commit identity may be baked into one; a manifest carrying them
is an initialise manifest sent to the wrong route.

Every other field is validated by exactly the rules `/api/initialise` applies,
with one addition: a `repos[].url` that embeds a credential
(`https://x-access-token:ghs_…@github.com/…`) is a `400` here, though it stays
legal on `/api/initialise`. git writes the clone URL verbatim into
`<dest>/.git/config`, which sits inside the workspace the snapshot captures and
is the one place the credential wipe below cannot reach.

It responds `202 {"status":"booting"}` and reports progress through the same
`GET /api/status` states as `/api/initialise` (`booting`, `cloning`, `setup`),
settling at a new terminal state, **`prepared`**. Before reporting it, the
credential config and the whole token cache are deleted and then re-checked to be
gone — if that deletion fails, so does the prepare. It never injects engine
credentials and never starts the A2A server. A second `/api/prepare` is a `409`,
which the control plane treats as success, because the job that drives it has to
be safe to retry.

Once setup starts, `GET /api/status` also reports per-command progress, in
manifest order and without command text; the steps stay in every later state and
are cleared when a new initialise or prepare is accepted:

```json
{"state": "setup", "setup": {"steps": [{"started_at": "2026-12-31T01:00:00.000Z", "duration_ms": 1200, "exit_code": 0}, {"started_at": "2026-12-31T01:00:01.200Z"}]}}
```

That wipe covers what the agent runtime itself writes — `$HOME/.throng` — and
nothing else. `setup_commands` run **with live credentials by design**, so
anything one of them chooses to persist elsewhere in `$HOME` (an `~/.npmrc` with
a registry token, a `~/.config/gh/hosts.yml` from a `gh auth login`, a
`~/.git-credentials` from a command that sets `credential.helper store`) lands in
the snapshot untouched: the wipe does not go looking for it. Nothing on the
default path does this — the image configures only `throng-creds`, whose `store`
mode discards what git hands it — so this is a property of the commands a project
supplies, and worth checking before enabling snapshots for one.

`prepared` is a rest state, not a failure state: a sandbox restored from a
snapshot resumes there and accepts exactly one `/api/initialise`, which is what
configures the agent for a specific task. A second one still gets a `409`.

Repositories are synced rather than cloned blind, on both routes: an absent
destination is cloned and checked out as before, a destination that is already a
work tree for the same remote is fetched, force-checked-out and reset to
`origin/<ref>`, and anything else — a different remote, a plain directory, a
dangling symlink — is removed and cloned fresh. `checkout -f` because a prepared
workspace is normally dirty (`npm ci` and `mix deps.get` rewrite tracked
lockfiles, and a plain checkout refuses to switch branches over them); it
discards modifications to **tracked** files only. There is deliberately no
`git clean` — the untracked `_build`, `deps` and `node_modules` a prepare leaves
behind are the entire point of a snapshot. A `ref` that is not a branch (a tag or
a SHA) is checked out and not reset, since it has no `origin/<ref>` to reset to.
