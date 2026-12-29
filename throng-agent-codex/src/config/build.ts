import { resolveConfig, type AgentConfig, type CodexConfig } from "a2a-codex";
import type { Manifest } from "@throng/agent-core";
import type { ResolvedCodexAgent } from "../manifest/codex-agent.js";

/**
 * 30 days, against a2a-codex's one-hour default. A context's Codex thread is
 * the task's memory of its own run, and a Throng task can sit paused overnight
 * or longer between turns; at the default the next message would silently open
 * a fresh thread and the agent would have forgotten everything it had done. The
 * window only has to outlive the sandbox, which no task does by this much.
 */
export const CODEX_SESSION_TTL_MS = 2_592_000_000;

/**
 * Builds a fully-defaulted a2a-codex config: a Throng base (name + full host
 * isolation + a deterministic bind) overlaid with the validated `agent.codex`
 * section and the caller's working directory — the primary repo, or the
 * workspace root when the manifest carries no repos.
 * `resolveConfig(undefined, overrides)` applies a2a-codex's own DEFAULTS
 * underneath our overrides, so every key the section left unset keeps the
 * wrapper's default.
 *
 * The `server` block is pinned explicitly (rather than left to a2a-codex's
 * env-var merge) so a container's HOSTNAME/PORT can never perturb the bind —
 * the A2A server must always listen on 0.0.0.0. A2A_PORT / ADVERTISE_HOST /
 * ADVERTISE_PROTOCOL are the intentional, Throng-controlled overrides —
 * ADVERTISE_PROTOCOL=https lets a TLS-terminating edge proxy (e.g. an E2B
 * sandbox) advertise https URLs in the agent card even though the process
 * itself serves plain http.
 */
export function buildAgentConfig(
  manifest: Manifest<ResolvedCodexAgent>,
  workingDirectory: string,
  additionalDirectories: string[] = [],
): Required<AgentConfig> {
  const s = manifest.agent.section;
  const codex: CodexConfig = {
    workingDirectory,
    model: s.model,
    // The working directory is the primary repo's destination, or the
    // workspace root when the manifest carries no repos — and in that second
    // case it is a plain directory Codex's git check would refuse to start in.
    // Whether the sandbox happens to hold a repo is not the task's choice.
    skipGitRepoCheck: true,
  };

  // Codex exposes reasoning effort only through its own config file, never as
  // an SDK option, so it is the one key the adapter synthesises rather than
  // renames. Attached only when the manifest asked for it, so the model's own
  // default effort holds otherwise.
  if (s.model_reasoning_effort !== undefined) {
    codex.configOverrides = { model_reasoning_effort: s.model_reasoning_effort };
  }

  // Straight renames, snake_case to the wrapper's field names. The section is
  // already validated against the wrapper's own value sets, so no casts.
  if (s.developer_instructions !== undefined) {
    codex.developerInstructions = s.developer_instructions;
  }
  if (s.web_search_mode !== undefined) codex.webSearchMode = s.web_search_mode;
  if (s.sandbox_mode !== undefined) codex.sandboxMode = s.sandbox_mode;
  if (s.approval_policy !== undefined) codex.approvalPolicy = s.approval_policy;
  if (s.network_access_enabled !== undefined) {
    codex.networkAccessEnabled = s.network_access_enabled;
  }

  // The manifest's directories first, then core's (today the attachments dir),
  // deduplicated: a manifest that already names the attachments dir would
  // otherwise grant Codex the same path twice. Left unset when empty so the
  // wrapper's own default stands.
  const dirs = [...new Set([...(s.additional_directories ?? []), ...additionalDirectories])];
  if (dirs.length > 0) codex.additionalDirectories = dirs;

  const overrides: Partial<AgentConfig> = {
    agentCard: {
      name: "Throng Agent A2A Codex",
      description: "Throng-controlled, Codex-backed A2A agent.",
      // A2A v1.0 requires at least one skill on the card, and a2a-codex
      // defaults to none. This agent's job is code generation, so it declares
      // one general software-development skill.
      skills: [
        {
          id: "software-development",
          name: "Software Development",
          description:
            "Writes, modifies, debugs, tests and refactors code in the workspace's repositories, and commits the results.",
          tags: ["code", "software-development", "debugging", "testing", "refactoring"],
        },
      ],
    },
    server: {
      hostname: "0.0.0.0",
      port: Number(process.env.A2A_PORT ?? 3030),
      advertiseHost: process.env.ADVERTISE_HOST ?? "localhost",
      advertiseProtocol: (process.env.ADVERTISE_PROTOCOL ?? "https") as "http" | "https",
      // Core 3.3.0 refuses a loopback request whose Host it does not know. E2B
      // forwards into the sandbox with a hostname the process never learns, so
      // the guard is switched off; the sandbox is the trust boundary and the
      // server already binds every interface.
      allowedHosts: ["*"],
    },
    codex,
    // `cleanupInterval` is deliberately left to the wrapper: it only controls
    // how often expired bindings are forgotten, which the ttl above already
    // decides the meaning of.
    session: { ttl: CODEX_SESSION_TTL_MS },
    // A Throng turn has no useful upper bound — a long build, a slow test suite
    // or a deep refactor can legitimately run for hours. a2a-codex does not
    // apply this timeout today (a Codex turn runs until Codex ends it or the
    // task is cancelled, and the field exists so a config shared with another
    // wrapper loads), but it is pinned at 0 anyway so a version that starts
    // honouring it cannot cut a turn short on an upgrade.
    timeouts: { prompt: 0 },
  };

  // Verbatim: core validated the keys and a2a-codex's applyAllowAll owns what
  // the mode does to the sandbox, approval and network settings. The cast
  // bridges core's structural twin of InteractionsConfig, whose `autoAnswer`
  // entries stay `unknown[]` because core cannot import the wrapper's rule type.
  if (manifest.agent.interactions) {
    overrides.interactions = manifest.agent.interactions as AgentConfig["interactions"];
  }

  // `mcp` is a sibling of `codex` on AgentConfig, not a field inside it.
  // `headers` holds a live bearer token and must never be logged. Attached
  // only when non-empty so an empty map never displaces a2a-codex's reserved
  // "a2a-subagents" key.
  if (Object.keys(manifest.mcp_servers).length > 0) {
    overrides.mcp = manifest.mcp_servers;
  }

  return resolveConfig(undefined, overrides);
}
