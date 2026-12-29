import type { FieldError } from "./types.js";

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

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

/**
 * What the wrapper's `resolveInteractionPolicy` asks of a timeout: a positive
 * finite number, integer or not. Being stricter here would be a `400` on a
 * value the engine would have honoured.
 */
const isPositiveNumber = (v: unknown): boolean =>
  typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * Splits the `agent` block into the keys every engine shares and the part that
 * is the adapter's own, validating only the shared keys.
 *
 * Presence is tested with `in`, never `!== undefined`: an explicit `null` for
 * `interactions` or an engine section is a present value of the wrong type (a
 * field error), and reading it as "absent" would silently drop what the caller
 * sent. What is inside `agent[platform]` is the adapter's to judge; this only
 * checks that it is a plain object.
 *
 * `platforms` is every registered platform key, so a section belonging to a
 * different engine can be named in the error rather than ignored.
 */
export function splitAgentBlock(
  agent: Record<string, unknown>,
  platform: string,
  platforms: readonly string[],
): SplitResult {
  const errors: FieldError[] = [];

  let interactions: InteractionsConfig | undefined;
  if ("interactions" in agent) {
    if (isObject(agent.interactions)) {
      validateInteractions(agent.interactions, errors);
      // Passed through as received: the keys are checked above, and the wrapper
      // owns the meaning of the values.
      interactions = agent.interactions as InteractionsConfig;
    } else {
      errors.push({ field: "agent.interactions", reason: "must be an object" });
    }
  }

  let section: Record<string, unknown> | undefined;
  if (platform in agent) {
    if (isObject(agent[platform])) {
      section = agent[platform] as Record<string, unknown>;
    } else {
      errors.push({ field: `agent.${platform}`, reason: "must be an object" });
    }
  }

  // Rejected rather than ignored: a claude section sent to a codex agent is a
  // caller who believes it configured something that will never be read. It is
  // an error, so it never reaches `legacy` below.
  for (const p of platforms) {
    if (p !== platform && p in agent) {
      errors.push({ field: `agent.${p}`, reason: `does not belong to platform ${platform}` });
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const consumed = new Set(["platform", "auth", "interactions", platform]);
  const legacy = Object.fromEntries(Object.entries(agent).filter(([key]) => !consumed.has(key)));

  return {
    ok: true,
    input: { platform, auth: agent.auth, interactions, section, legacy },
  };
}

function validateInteractions(interactions: Record<string, unknown>, errors: FieldError[]): void {
  for (const [key, value] of Object.entries(interactions)) {
    const field = `agent.interactions.${key}`;
    switch (key) {
      case "mode":
        if (!(INTERACTION_MODES as readonly unknown[]).includes(value)) {
          errors.push({ field, reason: `must be one of ${INTERACTION_MODES.join("/")}` });
        }
        break;
      case "timeoutMs":
      case "authTimeoutMs":
        if (!isPositiveNumber(value)) errors.push({ field, reason: "must be a positive number" });
        break;
      case "onTimeout":
        if (value !== "fail" && value !== "deny") errors.push({ field, reason: "must be one of fail/deny" });
        break;
      case "autoAnswer":
        if (!Array.isArray(value)) errors.push({ field, reason: "must be a list" });
        else validateAutoAnswer(value, interactions.mode, errors);
        break;
      default:
        errors.push({ field, reason: "is not an interactions setting" });
    }
  }
}

/** The three ways an `autoAnswer` rule can answer; the wrapper requires exactly one. */
const ANSWER_KEYS = ["kind", "optionId", "decline"] as const;

/**
 * The shape of each `autoAnswer` rule, and the one conflict `allow-all` has
 * with one. Both are things the wrapper refuses after `/api/initialise` has
 * already answered `202`: a malformed rule is a `TypeError` out of
 * `resolveInteractionPolicy` while the server is starting, and a declining rule
 * under `allow-all` is what `nonApprovingRuleConflicts` reports to
 * `assertNoAllowAllConflict`. Checked here, both are a field-level `400`.
 *
 * Only structure is judged: that there is a `match` and an `answer`, and that
 * the answer picks exactly one of the three ways to answer — the rules
 * `resolveInteractionPolicy` applies itself, with no reading of what any value
 * means. What is inside `match` is the wrapper's vocabulary (`kind`, `risk`,
 * `tool`, `mcpServer`, ...) and Throng does not own it, so a key or value in
 * there is still the wrapper's to accept or refuse; so is whether a given
 * `kind` or `optionId` counts as an approval.
 */
function validateAutoAnswer(
  rules: unknown[],
  mode: unknown,
  errors: FieldError[],
): void {
  rules.forEach((rule, i) => {
    const field = `agent.interactions.autoAnswer[${i}]`;
    if (!isObject(rule) || !isObject(rule.match) || !isObject(rule.answer)) {
      errors.push({ field, reason: "must be an object with match and answer" });
      return;
    }
    // Counted the way the wrapper counts it: a key explicitly set to undefined
    // is an absent key there, so it is one here too — core must not refuse a
    // rule the wrapper would have run.
    const answer = rule.answer;
    if (ANSWER_KEYS.filter((k) => answer[k] !== undefined).length !== 1) {
      errors.push({
        field: `${field}.answer`,
        reason: `must set exactly one of ${ANSWER_KEYS.join(", ")}`,
      });
      return;
    }
    // Neither engine can ask anybody under allow-all (claude runs with
    // bypassPermissions, codex `exec` has no interaction flow at all), so a
    // rule that declines could never be honoured and the wrapper refuses it
    // rather than ignoring it. An engine's own deny list is where a tool is
    // kept out under allow-all.
    if (mode === "allow-all" && answer.decline === true) {
      errors.push({
        field: `${field}.answer`,
        reason: "must be an approval (decline: true is refused) under interactions.mode allow-all",
      });
    }
  });
}
