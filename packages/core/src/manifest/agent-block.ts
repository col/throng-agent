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

const isPositiveInteger = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && v > 0;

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
        if (!isPositiveInteger(value)) errors.push({ field, reason: "must be a positive integer" });
        break;
      case "onTimeout":
        if (value !== "fail" && value !== "deny") errors.push({ field, reason: "must be one of fail/deny" });
        break;
      case "autoAnswer":
        if (!Array.isArray(value)) errors.push({ field, reason: "must be a list" });
        break;
      default:
        errors.push({ field, reason: "is not an interactions setting" });
    }
  }
}
