import {
  resolveAuth,
  type AgentInput,
  type AgentResult,
  type Env,
  type FieldError,
  type InteractionsConfig,
  type ResolvedAuth,
} from "@throng/agent-core";
import { CODEX_AUTH_SCHEMES } from "../config/credentials.js";

/**
 * Codex's own reasoning vocabulary, matched case-sensitively with no
 * normalisation: throngx lowercases before it sends, so `"High"` is a caller
 * bug worth surfacing rather than a spelling to quietly fix up.
 */
export const REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const;
export const SANDBOX_MODES = ["read-only", "workspace-write", "danger-full-access"] as const;
/** a2a-codex >= 2 refuses `untrusted` and `on-request` at start-up, so neither is accepted here. */
export const APPROVAL_POLICIES = ["never", "on-failure"] as const;
export const WEB_SEARCH_MODES = ["disabled", "cached", "live"] as const;

/** The validated `agent.codex` section: the manifest's names, the engine's values. */
export interface CodexSection {
  model: string;
  model_reasoning_effort?: (typeof REASONING_EFFORTS)[number];
  /** Trimmed; a blank value is dropped rather than stored, since Codex rejects one. */
  developer_instructions?: string;
  web_search_mode?: (typeof WEB_SEARCH_MODES)[number];
  sandbox_mode?: (typeof SANDBOX_MODES)[number];
  approval_policy?: (typeof APPROVAL_POLICIES)[number];
  network_access_enabled?: boolean;
  additional_directories?: string[];
}

/**
 * Every key `agent.codex` accepts. The list is closed: a key that is not here
 * was either misspelled or belongs to another engine, and silently ignoring it
 * boots an agent the caller does not think it asked for.
 *
 * `auth` and `interactions` are deliberately absent — they are agent-level
 * keys that core lifts out of the block before the adapter sees it, so writing
 * one inside the section is an error, not a second place to set it.
 */
export const CODEX_SECTION_KEYS = [
  "model",
  "model_reasoning_effort",
  "developer_instructions",
  "web_search_mode",
  "sandbox_mode",
  "approval_policy",
  "network_access_enabled",
  "additional_directories",
] as const satisfies readonly (keyof CodexSection)[];

const SECTION_KEYS = new Set<string>(CODEX_SECTION_KEYS);

const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  (values as readonly unknown[]).includes(value);

const mustBeOneOf = (values: readonly string[]): string => `must be one of ${values.join("/")}`;

const isNonBlankString = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

/** The resolved, Codex-shaped agent payload stored on `manifest.agent`. */
export interface ResolvedCodexAgent {
  /**
   * The validated section: every key known, every enum checked, a blank
   * `developer_instructions` already dropped. It never carries a credential —
   * `auth` is an agent-level key core lifts out of the block, and it is not a
   * section key, so a token written at `agent.codex.auth` is a field error
   * rather than a second, long-lived plaintext copy riding along in here.
   */
  section: CodexSection;
  auth: ResolvedAuth | null;
  /** Agent-level `interactions`, passed to the wrapper verbatim. */
  interactions: InteractionsConfig | undefined;
}

export function validateCodexAgent(
  input: AgentInput,
  env: Env,
): AgentResult<ResolvedCodexAgent> {
  const errors: FieldError[] = [];
  let auth: ResolvedAuth | null = null;

  // Codex has only ever had the v2 shape, so unlike Claude there is no flat
  // mode to keep working: a key left at agent level is a caller writing
  // Claude's shape out of habit, and reading past it would boot an agent
  // configured with none of what that key asked for.
  for (const key of Object.keys(input.legacy)) {
    errors.push({ field: `agent.${key}`, reason: "codex settings belong in agent.codex" });
  }

  // Core has already checked that a present `agent.codex` is an object (an
  // explicit null is rejected there, not read as absent), so undefined here
  // means the caller sent no section at all.
  const section =
    input.section === undefined ? null : validateSection(input.section, input.interactions, errors);
  if (section === null) errors.push({ field: "agent.codex", reason: "is required" });

  // resolveAuth reads the `auth` key off the object it is given, and the split
  // has already lifted it out of the block, so it is handed back in one.
  const authResult = resolveAuth({ auth: input.auth }, env, CODEX_AUTH_SCHEMES);
  if (authResult.ok) auth = authResult.auth;
  else errors.push(...authResult.errors);

  if (errors.length > 0 || section === null) return { ok: false, errors };

  return { ok: true, agent: { section, auth, interactions: input.interactions } };
}

/**
 * Reads the section key by key, keeping only what validated. Presence is tested
 * with `in` rather than `!== undefined`, so an explicit null is a value of the
 * wrong type instead of a key the caller never wrote.
 *
 * The returned section is only meaningful when no error was pushed; the caller
 * drops it otherwise.
 */
function validateSection(
  raw: Record<string, unknown>,
  interactions: InteractionsConfig | undefined,
  errors: FieldError[],
): CodexSection {
  for (const key of Object.keys(raw)) {
    if (!SECTION_KEYS.has(key)) {
      errors.push({ field: `agent.codex.${key}`, reason: "is not a codex setting" });
    }
  }

  // `model` is the one required key: the caller always names the model it is
  // paying for, so a missing or blank one is a bug rather than a request for
  // whatever default the engine would otherwise pick.
  if (!isNonBlankString(raw.model)) {
    errors.push({ field: "agent.codex.model", reason: "must be a non-empty string" });
  }
  // Asserted, not checked: when the value was not a string the error above has
  // already been recorded and the caller throws this section away.
  const section: CodexSection = { model: raw.model as string };

  if ("model_reasoning_effort" in raw) {
    if (isOneOf(REASONING_EFFORTS, raw.model_reasoning_effort)) {
      section.model_reasoning_effort = raw.model_reasoning_effort;
    } else {
      errors.push({
        field: "agent.codex.model_reasoning_effort",
        reason: mustBeOneOf(REASONING_EFFORTS),
      });
    }
  }
  if ("developer_instructions" in raw) {
    if (typeof raw.developer_instructions !== "string") {
      errors.push({ field: "agent.codex.developer_instructions", reason: "must be a string" });
    } else {
      // Codex refuses a blank developer instruction, so a whitespace-only value
      // is dropped here rather than stored as "" and failed on at boot.
      const trimmed = raw.developer_instructions.trim();
      if (trimmed !== "") section.developer_instructions = trimmed;
    }
  }
  if ("web_search_mode" in raw) {
    if (isOneOf(WEB_SEARCH_MODES, raw.web_search_mode)) {
      section.web_search_mode = raw.web_search_mode;
    } else {
      errors.push({ field: "agent.codex.web_search_mode", reason: mustBeOneOf(WEB_SEARCH_MODES) });
    }
  }
  if ("sandbox_mode" in raw) {
    if (isOneOf(SANDBOX_MODES, raw.sandbox_mode)) {
      section.sandbox_mode = raw.sandbox_mode;
    } else {
      errors.push({ field: "agent.codex.sandbox_mode", reason: mustBeOneOf(SANDBOX_MODES) });
    }
  }
  if ("approval_policy" in raw) {
    if (isOneOf(APPROVAL_POLICIES, raw.approval_policy)) {
      section.approval_policy = raw.approval_policy;
    } else {
      errors.push({ field: "agent.codex.approval_policy", reason: mustBeOneOf(APPROVAL_POLICIES) });
    }
  }
  if ("network_access_enabled" in raw) {
    if (typeof raw.network_access_enabled === "boolean") {
      section.network_access_enabled = raw.network_access_enabled;
    } else {
      errors.push({ field: "agent.codex.network_access_enabled", reason: "must be a boolean" });
    }
  }
  if ("additional_directories" in raw) {
    const dirs = raw.additional_directories;
    if (Array.isArray(dirs) && dirs.every(isNonBlankString)) {
      section.additional_directories = dirs;
    } else {
      errors.push({
        field: "agent.codex.additional_directories",
        reason: "must be a list of non-empty strings",
      });
    }
  }

  // a2a-codex's allow-all path opens the sandbox and the network itself, so a
  // narrower setting here is a caller who believes it got both. Caught at
  // validation it is a field-level 400 on initialise rather than a boot failure
  // after that call already answered 202.
  if (interactions?.mode === "allow-all") {
    if ("sandbox_mode" in raw && raw.sandbox_mode !== "danger-full-access") {
      errors.push({
        field: "agent.codex.sandbox_mode",
        reason: "must be danger-full-access (or absent) under interactions.mode allow-all",
      });
    }
    if (raw.network_access_enabled === false) {
      errors.push({
        field: "agent.codex.network_access_enabled",
        reason: "must be true (or absent) under interactions.mode allow-all",
      });
    }
  }

  return section;
}
