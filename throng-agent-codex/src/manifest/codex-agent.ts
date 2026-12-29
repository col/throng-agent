import {
  resolveAuth,
  type AgentInput,
  type AgentResult,
  type Env,
  type FieldError,
  type ResolvedAuth,
} from "@throng/agent-core";
import { CODEX_AUTH_SCHEMES } from "../config/credentials.js";

const SANDBOX_MODES = new Set(["read-only", "workspace-write", "danger-full-access"]);
const APPROVAL_POLICIES = new Set(["never", "on-failure"]);

/** The resolved, Codex-shaped agent payload stored on `manifest.agent`. */
export interface ResolvedCodexAgent {
  /**
   * Raw agent keys (model, sandbox_mode, approval_policy, ...), minus `auth`
   * — the plaintext credential already lives resolved on `auth` below, so
   * leaving a second, raw copy here would just be a long-lived plaintext
   * secret sitting in a bag nothing needs it to be in.
   */
  keys: Record<string, unknown>;
  auth: ResolvedAuth | null;
}

export function validateCodexAgent(
  input: AgentInput,
  env: Env,
): AgentResult<ResolvedCodexAgent> {
  const errors: FieldError[] = [];
  let auth: ResolvedAuth | null = null;

  // One bag for now, so today's flat `agent.x` keeps behaving as it does and the
  // error paths below stay `agent.<key>`. Codex's real shape — the section only,
  // with no legacy mode at all — is the Codex adapter's own rework.
  const a = input.section ?? input.legacy;
  if ("model" in a && typeof a.model !== "string") {
    errors.push({ field: "agent.model", reason: "must be a string" });
  }
  if ("sandbox_mode" in a && !SANDBOX_MODES.has(a.sandbox_mode as string)) {
    errors.push({
      field: "agent.sandbox_mode",
      reason: "must be one of read-only/workspace-write/danger-full-access",
    });
  }
  if ("approval_policy" in a && !APPROVAL_POLICIES.has(a.approval_policy as string)) {
    errors.push({
      field: "agent.approval_policy",
      reason: "must be one of never/on-failure",
    });
  }
  // resolveAuth reads the `auth` key off the object it is given, and the split
  // has already lifted it out of the block, so it is handed back in one.
  const authResult = resolveAuth({ auth: input.auth }, env, CODEX_AUTH_SCHEMES);
  if (authResult.ok) auth = authResult.auth;
  else errors.push(...authResult.errors);

  if (errors.length > 0) return { ok: false, errors };

  // No `auth` to strip from `a`: the split consumed it at agent level, so the
  // raw-keys bag already carries no second copy of the plaintext token.
  return { ok: true, agent: { keys: a, auth } };
}
