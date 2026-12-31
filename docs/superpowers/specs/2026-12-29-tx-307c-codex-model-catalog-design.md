# TX-307 C: Codex model catalog and effort pass-through (design)

> Copied verbatim from `col/throngx` `docs/superpowers/specs/2026-12-29-tx-307c-codex-model-catalog.md`. §4.1 is this repo; §4.2 is throngx (its own plan lives there).

**Status:** design for approval (revised 2026-12-30: boot-time catalog preflight instead of any list) · **Repos:** `throngx`, `throng-agent` · **Parent:** [TX-307 audit](2026-12-29-tx-307-codex-feature-parity-audit.md) · **Written:** 2026-12-29; reassessed against `main` after TX-315 and revised 2026-12-30

## 1. Intent

The Codex model and effort lists come from the `codex_sdk` registry and
nothing else. No repo in the chain keeps a hand-maintained list of acceptable
efforts: throngx offers what the registry declares, passes the chosen value
through, the agent passes it through, and the Codex CLI inside the sandbox is
the only thing that may refuse it. The catalogue's docs say what its code does.

## 2. Decision (user, 2026-12-30)

Three repos could each hold an effort list (the `codex_sdk` hex registry, the
throng-agent Codex adapter, the a2a-codex wrapper's Codex SDK), and none of
them is the definitive source; only the Codex CLI the image ships is. A
hardcoded list in throng-agent or throngx therefore only ever gatekeeps
against a dependency that is expected to be updated shortly after the
registry anyway. **Keep it open:** pass any effort through and let the CLI
raise if it does not accept the value. This supersedes spec A §5.4's
`model_reasoning_effort` enum and the "calls made" line in A §7 about the
effort vocabulary.

## 3. What `main` already does (TX-315)

`codex_sdk` is 0.24.0; the registry dropped `gpt-5.5`. `Catalog` gained an
optional `default/0`; `Catalog.Codex.default/0` answers from
`Codex.Models.default_model(:api)`; the `:codex` platform entry carries no
default model. Tests treat the Codex model id as opaque. The current registry
lists nine models; the default, `gpt-6.3-astra`, declares
`low, medium, high, xhigh, max, ultra, persistent`, and `persistent` is new.

## 4. Changes

### 4.1 throng-agent: no list, validate against the CLI's own catalog at boot

**Facts (checked 2026-12-30 on the CLI the image ships, `codex-cli 0.174.0`):**

- `codex debug models` prints the CLI's model catalog as JSON: per model `slug`,
  `visibility`, `priority`, `default_reasoning_level` and
  `supported_reasoning_levels: [{effort, description}]`. It refreshes from the
  account when it can and falls back to the catalog bundled in the binary.
- `codex debug models --bundled` dumps only the bundled catalog: no network, no
  key, ~1 MB of JSON, exit 0 (tested with an empty `CODEX_HOME` and no
  credentials). It is authoritative for *this binary*, which is the only thing
  that will ever run the turn.
- The a2a-codex wrapper already shells out to `codex debug models` at start-up
  for `model: "auto"` (`src/codex/model-resolver.ts`, 15 s cap, cache fallback),
  so the pattern is established upstream.
- The 0.174 bundled catalog's listed models are `gpt-6.2-sol`, `gpt-6.2-astra`,
  `gpt-6-astra`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-sol`, `gpt-6-luna`,
  `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5`; efforts
  `low…ultra` (`gpt-6-luna`, `gpt-5.6-luna`, `gpt-5.5` stop short of `ultra`).
  It does **not** list `gpt-6.3-astra`, which is what throngx's `codex_sdk`
  0.24 registry now defaults new configs to, and no bundled model offers
  `persistent`. The SDK's TypeScript type does name `persistent`, so the
  refreshed catalog may differ from the bundled one. This is exactly the drift
  a boot-time check against the real binary catches and a hardcoded list never
  could.

**Change.** In `throng-agent-codex`:

1. `model_reasoning_effort` validation becomes shape-only: any non-blank
   string, trimmed; `REASONING_EFFORTS` is deleted. `validateAgent` stays
   synchronous and list-free.
2. New boot preflight, `catalog.ts`, run from `createA2AServer` before the
   wrapper starts (credentials are injected by then, so the refreshing form
   can use the account):
   - resolve the `codex` binary the way the SDK does (the resolution already
     written for `scripts/check-engine-binaries.mjs` moves into the adapter as
     a module and the script imports it);
   - run `codex debug models` with a 15 s cap and `CODEX_HOME` as the process
     has it; on any failure (spawn error, timeout, non-zero exit, unparseable
     output) run `codex debug models --bundled`; if that fails too, log a
     warning naming the failure and **proceed without validation**, never
     block the boot on the check itself;
   - find `slug === codex.model` among models whose `visibility` is not
     `hide`/`none`. Absent → throw a `CatalogMismatch` for step `agent.model`
     with message `model "<m>" is not in this Codex CLI's catalog (codex-cli
     <version>); listed: <slugs>`. Present and `model_reasoning_effort` set
     but not among `supported_reasoning_levels[].effort` → throw for step
     `agent.model_reasoning_effort` with `model "<m>" supports: <efforts>`.
   - `classifyBootError` maps `CatalogMismatch` to its step so `/api/status`
     reports `agent.model` / `agent.model_reasoning_effort` and throngx shows
     it as the boot failure, at initialise, before any turn.
3. The adapter's start log gains `catalogSource: "account" | "bundled" | "unavailable"`
   and `catalogModels: <count>`; never the catalog body.
4. `docs/manifest.md`: the effort row says "any value this image's Codex CLI
   accepts for the model; checked at boot against `codex debug models`, which
   is the only source of truth"; a short "Catalog preflight" paragraph.
5. Tests: `catalog.ts` unit-tested with a fake runner (account catalog,
   bundled fallback, both failing → warn and proceed, model missing, effort
   unsupported, effort absent, hidden model treated as absent); the adapter
   boot path with the fake; `check-engine-binaries.mjs` still passes via the
   shared resolver. Changeset: `throng-agent-codex` minor.

**Why this and not a list anywhere:** the binary that will run the turn is
asked, at the moment the manifest arrives, and answers for its own version
and (when reachable) the account. Nothing in throngx or throng-agent has to
be kept in step with anything; a `codex_sdk` bump that gets ahead of the
image surfaces as a precise initialise failure naming the catalog, which is
the feedback the user asked for.

**Follow-up (not this spec):** the same catalog could be served by the agent
to throngx so the picker is driven by the image's CLI rather than by a hex
package. Noted for the parent's Phase 2.

### 4.2 throngx: honest catalogue

`Throng.Agents.Catalog.Codex`: delete `codex_model?/1`; rewrite the moduledoc
and the test moduledoc (there is no name filter; the registry is the only
source; efforts are passed through unfiltered by decision above) and add the
bump procedure: bump `codex_sdk`; run `mix test test/throng/agents`; for
every removed model that stored configs reference
(`Project.default_agent_config`, `Task.agent_config`,
`ScheduledTask.agent_config`, `AgentSession.agent_config`) ship a data
migration in the shape of `move_opus_4_8_configs_to_opus_5`; a new effort id
needs no action anywhere. No behaviour change; existing tests stay.

## 5. Non-goals

A snapshot of the model list (TX-315's opaque-id direction); any effort
allowlist in any repo; a per-project model list; runtime discovery; Linear
(spec E).

## 6. Value

4.1 is required: on `main` today throngx defaults new Codex configs to
`gpt-6.3-astra`, which the image's bundled catalog does not list, and offers
`persistent`, which the merged adapter rejects with a 400. With 4.1 the
adapter stops gatekeeping and instead reports, at initialise, exactly what the
binary in the sandbox will and will not run. 4.2 is a few lines of dead code
and misleading docs.
