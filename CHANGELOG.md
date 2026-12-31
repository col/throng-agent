# Changelog

What each release of throng-agent changes, newest first. The version is the git tag; the same version is the `ghcr.io/col/throng-agent` image tag and the `@throng/agent` npm version.

## v0.5.1 (2026-12-31)

Per-command setup progress in GET /api/status (TX-327), and a GitHub release with a changelog for every tag (TX-319).

- **Status:** once setup starts, `GET /api/status` reports `setup.steps`: each setup command's `started_at`, `duration_ms` and `exit_code`, in manifest order. Entries carry no command text, are kept after setup in every later state, and are cleared when a new initialise or prepare is accepted, so a sandbox restored from a snapshot never reports the snapshot build's steps.
- **npm:** each release now has a GitHub release with its changelog section and the `throng-agent.tgz` tarball attached.

## v0.5.0 (2026-12-30)

First stable 0.5.x: the v2 agent block and Codex parity, wrapper bumps, and per-turn run options for Claude. Contains everything in v0.5.0-beta.1 plus TX-304.

- **Breaking:** for adapter authors, `EngineAdapter.validateAgent` now receives the validated `AgentInput` rather than the raw manifest.
- **Manifest:** the `agent` block is restructured into shared `platform`, `auth` and `interactions` keys plus exactly one strict engine section, `agent.claude` or `agent.codex`, matching `platform`. Unknown keys, another engine's section or a stray agent-level key are rejected with a field-level 400 (TX-307).
- **Manifest:** `CODEX_API_KEY`, `CODEX_HOME` and `OPENAI_BASE_URL` are reserved env keys.
- **Claude:** the flat `agent` shape is still accepted but deprecated, with one warning per initialise. A flat `permission_mode: bypassPermissions` becomes `interactions.mode: allow-all`, which removes the `AskUserQuestion` tool: a behaviour change for existing manifests.
- **Claude:** per-turn run options (TX-304): a message may carry `urn:a2a-wrapper:run-options:v1` with `{ model, effort }` and that turn runs on them, while a message without it runs on the initialised model as before. The agent card lists the key under `capabilities.extensions`; there is no allow-list.
- **Claude:** a2a-claude 1.1.0 → 1.4.0; the Claude Agent SDK is unchanged at 0.3.337.
- **Codex:** `agent.codex` maps onto a2a-codex with the sandbox's fixed settings, giving a Codex agent parity with Claude for what a Throng task depends on.
- **Codex:** `CODEX_API_KEY` is always scrubbed, and boot refuses when a Codex login sits on disk, so usage is billed only to the injected credential.
- **Codex:** a2a-codex 2.1.0 → 2.3.0; the Codex SDK is unchanged at 0.174.0.
- **Image:** the image build now fails if either engine's platform binary is missing.
- **npm:** `@a2a-wrapper/core` 3.1.0 → 3.5.0, with its loopback `Host` guard disabled (`server.allowedHosts: ["*"]`) so A2A requests forwarded on loopback inside the sandbox are not refused.

## v0.5.0-beta.1 (2026-12-29)

Prerelease for the Codex soak: the v2 agent block and Codex parity (TX-307 A) and the wrapper bumps (TX-307 B). A minor, because the manifest contract changes.

- **Breaking:** for adapter authors, `EngineAdapter.validateAgent` now receives the validated `AgentInput` rather than the raw manifest.
- **Manifest:** the `agent` block is restructured into shared `platform`, `auth` and `interactions` keys plus exactly one strict engine section, `agent.claude` or `agent.codex`. Unknown keys, another engine's section or a stray agent-level key are rejected with a field-level 400.
- **Manifest:** `CODEX_API_KEY`, `CODEX_HOME` and `OPENAI_BASE_URL` are reserved env keys.
- **Claude:** the flat `agent` shape is still accepted but deprecated, with one warning per initialise. A flat `permission_mode: bypassPermissions` becomes `interactions.mode: allow-all`, which removes the `AskUserQuestion` tool: a behaviour change for existing manifests.
- **Claude:** a2a-claude 1.1.0 → 1.4.0; the Claude Agent SDK is unchanged at 0.3.337.
- **Codex:** `agent.codex` accepts `model`, `model_reasoning_effort` (passed via `configOverrides`), `developer_instructions`, `web_search_mode`, sandbox, approval and network settings, and additional directories. Under `allow-all` the sandbox and network are opened and MCP tools are pre-approved.
- **Codex:** the adapter fixes `skipGitRepoCheck`, a 30-day session TTL and no prompt timeout, since these belong to the sandbox rather than the task.
- **Codex:** `CODEX_API_KEY` is always scrubbed, and boot refuses when a Codex login sits on disk (`$CODEX_HOME/auth.json` or a keyring login).
- **Codex:** a2a-codex 2.1.0 → 2.3.0; the Codex SDK is unchanged at 0.174.0. The start-up log gains `developerInstructionsChars` (the length only, not the text).
- **Image:** the image build now fails if either engine's platform binary is missing.
- **npm:** `@a2a-wrapper/core` 3.1.0 → 3.5.0, with `server.allowedHosts: ["*"]` in both adapters. Core 3.3.0's loopback `Host` guard would otherwise refuse A2A requests that the sandbox forwarder delivers on loopback; the sandbox is the trust boundary.

## v0.4.3-beta.2 (2026-12-29)

Prerelease: the v2 agent block and Codex adapter parity (TX-307 A).

- **Breaking:** for adapter authors, `EngineAdapter.validateAgent` now receives `AgentInput` rather than the raw manifest.
- **Manifest:** a v2 `agent` block shared by both engines: engine-neutral intent in `platform`, `auth` and `interactions`, engine parameters in one strict section (`agent.claude` or `agent.codex`) that must be the one `platform` names. Unknown keys are rejected rather than silently ignored.
- **Manifest:** contract fixtures under `throng-agent/fixtures/` pin the exact `/api/initialise` bodies the control plane will send.
- **Claude:** Claude reads `agent.claude`. The flat shape is still accepted as a deprecated legacy mode, with one warning per initialise naming the keys, until one stable image release after the control plane ships v2.
- **Claude:** with no `interactions` sent, a flat `permission_mode: bypassPermissions` becomes `interactions.mode: allow-all`, under which the wrapper removes the `AskUserQuestion` tool. This is a live behaviour change for existing manifests.
- **Codex:** `agent.platform: "codex"` now boots a Codex agent on a2a-codex 2.1.0: `model` (required), reasoning effort via `configOverrides`, developer instructions, web search, sandbox, approval and network settings, and additional directories merged with the attachments directory. The adapter fixes `skipGitRepoCheck`, a 30-day session TTL and no prompt timeout.
- **Codex:** billing matches Claude's guarantee: `CODEX_API_KEY` is scrubbed unconditionally, `CODEX_API_KEY`, `CODEX_HOME` and `OPENAI_BASE_URL` are reserved, and boot refuses when an on-disk Codex login would outrank the injected credential.
- **Image:** as a prerelease it does not move the image's `latest` or `0.4` tags.
- **npm:** published to the `beta` dist-tag, staged rather than published directly, so it goes live only after `npm stage approve`.

## v0.4.3-beta.1 (2026-12-29)

Prerelease with no agent code changes, cut to prove the staged npm release path (TA-15).

## v0.4.2 (2026-12-12)

Node 24 image, verified GitHub CLI download, dependency security fixes. No API change; the npm package now needs Node 22 or newer.

- **Breaking:** `engines.node` rises from `>=20` to `>=22`: the npm package no longer installs cleanly on Node 20. CI and the README's Ubuntu recipe now test on Node 24.
- **Image:** the base moves from `node:20-slim` (Node 20, end-of-life) to `node:24-trixie-slim` (Node 24.24.0, Debian 13), so sandboxes built from this image run Node 24.
- **Image:** the GitHub CLI is bumped to 2.107.0, and its tarball is now verified against the release's sha256 checksums before install.
- **npm:** advisories fixed by moving to `@modelcontextprotocol/sdk` 1.32.2 and `express` 4.22.2. Moderate advisories in `uuid` and `qs` remain, with no fix in range.
