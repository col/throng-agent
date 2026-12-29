import {
  log,
  resolveAuth,
  type AgentInput,
  type AgentResult,
  type Env,
  type FieldError,
  type InteractionsConfig,
  type ResolvedAuth,
} from "@throng/agent-core";
import { CLAUDE_AUTH_SCHEMES } from "../config/credentials.js";
import { EMPTY_PLUGINS, resolvePlugins, type ResolvedPlugins } from "../config/plugins.js";

const PERMISSION_MODES = new Set(["acceptEdits", "dontAsk", "plan", "bypassPermissions"]);
const EFFORT_LEVELS = new Set(["low", "medium", "high", "xhigh", "max"]);
const THINKING_TYPES = new Set(["adaptive", "disabled", "enabled"]);
const OUTPUT_FORMAT_TYPES = new Set(["json_schema"]);

/**
 * Every key `agent.claude` accepts. The list is closed in both shapes: a key
 * that is not here was either misspelled or belongs to another engine, and
 * silently ignoring it boots an agent the caller does not think it asked for.
 *
 * `auth` and `interactions` are deliberately absent — they are agent-level
 * keys that core lifts out of the block before the adapter sees it, so writing
 * one inside the section is an error, not a second place to set it.
 */
export const CLAUDE_SECTION_KEYS = [
  "model",
  "effort",
  "thinking",
  "permission_mode",
  "system_prompt_append",
  "custom_system_prompt",
  "allowed_tools",
  "disallowed_tools",
  "max_turns",
  "output_format",
  "plugins",
] as const;

const SECTION_KEYS = new Set<string>(CLAUDE_SECTION_KEYS);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The resolved, Claude-shaped agent payload stored on `manifest.agent`. */
export interface ResolvedClaudeAgent {
  /**
   * Raw agent keys (model, tools, system prompts, max_turns, permission_mode)
   * — never `auth`. The plaintext credential already lives resolved on `auth`
   * below, so leaving a second, raw copy here would just be a long-lived
   * plaintext secret sitting in a bag nothing needs it to be in. Core consumes
   * `agent.auth` in the split, and `auth` is not a section key, so neither
   * shape can smuggle one in.
   */
  keys: Record<string, unknown>;
  plugins: ResolvedPlugins;
  auth: ResolvedAuth | null;
  /** Agent-level `interactions`, or what legacy `bypassPermissions` translates to. */
  interactions: InteractionsConfig | undefined;
  /** True when no `agent.claude` section was sent, so the keys came from the deprecated flat shape. */
  legacy: boolean;
}

export function validateClaudeAgent(
  input: AgentInput,
  env: Env,
): AgentResult<ResolvedClaudeAgent> {
  const errors: FieldError[] = [];
  let plugins: ResolvedPlugins = EMPTY_PLUGINS;
  let auth: ResolvedAuth | null = null;

  // Two shapes, one reader. `agent.claude` is the supported one; the flat keys
  // are what Throng shipped first and still accepts, with a deprecation warning
  // and its own error paths. They are never mixed: once a section is present,
  // a leftover flat key is a caller who thinks it configured something that
  // will never be read.
  const legacy = input.section === undefined;
  const a = input.section ?? input.legacy;
  const prefix = legacy ? "agent." : "agent.claude.";

  if (!legacy) {
    for (const key of Object.keys(input.legacy)) {
      errors.push({ field: `agent.${key}`, reason: "belongs in agent.claude" });
    }
  }
  for (const key of Object.keys(a)) {
    if (!SECTION_KEYS.has(key)) {
      errors.push({ field: `${prefix}${key}`, reason: "is not a claude setting" });
    }
  }
  // One line per validation, not per key, and only when there is something to
  // move: the key names only — a value here could be a token or a prompt.
  if (legacy && Object.keys(a).length > 0) {
    log.warn(
      "agent block uses the deprecated flat claude shape; move these keys into agent.claude",
      { keys: Object.keys(a) },
    );
  }

  // The flat shape predates `interactions`, so `bypassPermissions` is the only
  // way it could ever express "nobody is asked anything" — translated here so
  // the wrapper's allow-all path runs for those callers too. An explicit
  // block always wins: the caller said what it meant.
  const interactions: InteractionsConfig | undefined =
    input.interactions ??
    (legacy && a.permission_mode === "bypassPermissions" ? { mode: "allow-all" } : undefined);

  if ("permission_mode" in a && !PERMISSION_MODES.has(a.permission_mode as string)) {
    errors.push({
      field: `${prefix}permission_mode`,
      reason: "must be one of acceptEdits/dontAsk/plan/bypassPermissions",
    });
  }
  // Two ways the two permission statements can contradict each other. Under
  // allow-all, a2a-claude refuses the combination at start-up (allow-all sets
  // bypassPermissions itself); caught here it is a field-level 400 at the API
  // boundary rather than a boot failure after initialise returned 202. Under
  // ask, nothing downstream refuses anything — applyAllowAll only runs for
  // allow-all — so a caller who wrote "ask me" would boot an agent running
  // with bypass that is never asked. `auto` is deliberately left alone: it
  // means "nobody is asked, the engine's own configuration decides", which is
  // exactly what a permission_mode is for.
  if ("permission_mode" in a) {
    if (interactions?.mode === "allow-all" && a.permission_mode !== "bypassPermissions") {
      errors.push({
        field: `${prefix}permission_mode`,
        reason: "must be bypassPermissions (or absent) under interactions.mode allow-all",
      });
    } else if (interactions?.mode === "ask" && a.permission_mode === "bypassPermissions") {
      errors.push({
        field: `${prefix}permission_mode`,
        reason: "must be one of acceptEdits/dontAsk/plan (or absent) under interactions.mode ask",
      });
    }
  }
  if ("model" in a && typeof a.model !== "string") {
    errors.push({ field: `${prefix}model`, reason: "must be a string" });
  }
  // Type-checked rather than forwarded blind. `build.ts` attaches each of
  // these only when it already has the right type, so a wrong-typed value used
  // to be dropped on the floor: a non-string system_prompt_append booted an
  // agent without the Throng prompt, and a `disallowed_tools: "Bash"` booted
  // one with no deny list at all — both after initialise had answered 202. The
  // value ranges stay the wrapper's business; only the type is Throng's.
  for (const key of ["system_prompt_append", "custom_system_prompt"] as const) {
    if (key in a && typeof a[key] !== "string") {
      errors.push({ field: `${prefix}${key}`, reason: "must be a string" });
    }
  }
  for (const key of ["allowed_tools", "disallowed_tools"] as const) {
    if (key in a && !(Array.isArray(a[key]) && (a[key] as unknown[]).every((t) => typeof t === "string"))) {
      errors.push({ field: `${prefix}${key}`, reason: "must be a list of strings" });
    }
  }
  if ("max_turns" in a && typeof a.max_turns !== "number") {
    errors.push({ field: `${prefix}max_turns`, reason: "must be a number" });
  }
  if ("effort" in a && !EFFORT_LEVELS.has(a.effort as string)) {
    errors.push({ field: `${prefix}effort`, reason: "must be one of low/medium/high/xhigh/max" });
  }
  // The two system-prompt keys are mutually exclusive in the SDK: one appends
  // to the built-in prompt, the other replaces it, and sending both means the
  // caller does not know which it will get.
  if ("system_prompt_append" in a && "custom_system_prompt" in a) {
    errors.push({
      field: `${prefix}custom_system_prompt`,
      reason: "cannot be combined with system_prompt_append",
    });
  }
  if ("thinking" in a) {
    const t = a.thinking;
    if (!isObject(t) || !THINKING_TYPES.has(t.type as string)) {
      errors.push({
        field: `${prefix}thinking`,
        reason: "must be an object with type adaptive/disabled/enabled",
      });
    } else if (
      t.type === "enabled" &&
      (typeof t.budget_tokens !== "number" || !Number.isInteger(t.budget_tokens) || t.budget_tokens < 1024)
    ) {
      errors.push({
        field: `${prefix}thinking.budget_tokens`,
        reason: "must be an integer >= 1024 when type is enabled",
      });
    }
  }
  // Duplicates a2a-claude's own shape check on purpose. The wrapper validates
  // in initialize(), so a bad value there fails the boot after initialise has
  // already returned 202; validating here turns it into a field-level 400 at
  // the API boundary, consistent with how permission_mode, model, effort and
  // thinking are already handled. The `schema` body is
  // deliberately not inspected — Throng does not own JSON Schema validity, and
  // the SDK reports an unusable schema at turn time.
  if ("output_format" in a) {
    const o = a.output_format;
    if (!isObject(o) || !OUTPUT_FORMAT_TYPES.has(o.type as string)) {
      errors.push({
        field: `${prefix}output_format`,
        reason: "must be an object with type json_schema",
      });
    } else if (!isObject(o.schema)) {
      errors.push({
        field: `${prefix}output_format.schema`,
        reason: "must be a JSON Schema object",
      });
    }
  }
  const resolution = resolvePlugins(a.plugins);
  if (resolution.ok) plugins = resolution.resolved;
  // resolvePlugins builds its own `agent.plugins[...]` paths; under a section
  // those keys live a level deeper, so the prefix is re-based here rather than
  // threaded through a resolver that has no other reason to know about it.
  else errors.push(...resolution.errors.map((e) => ({ ...e, field: e.field.replace(/^agent\./, prefix) })));

  // resolveAuth reads the `auth` key off the object it is given, and the split
  // has already lifted it out of the block, so it is handed back in one.
  const authResult = resolveAuth({ auth: input.auth }, env, CLAUDE_AUTH_SCHEMES);
  if (authResult.ok) auth = authResult.auth;
  else errors.push(...authResult.errors);

  if (errors.length > 0) return { ok: false, errors };

  return { ok: true, agent: { keys: a, plugins, auth, interactions, legacy } };
}
