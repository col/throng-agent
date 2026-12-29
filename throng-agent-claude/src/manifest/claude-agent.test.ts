import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { log, splitAgentBlock, type AgentInput } from "@throng/agent-core";
import { validateClaudeAgent } from "./claude-agent.js";

// Core splits the `agent` block before any adapter sees it, so the fixtures below
// are written as the block a caller sends and run through the real split — which
// keeps them honest about what the validator is actually handed.
const agentInput = (agent: Record<string, unknown>): AgentInput => {
  const split = splitAgentBlock({ platform: "claude", ...agent }, "claude", ["claude", "codex"]);
  if (!split.ok) throw new Error(`not a splittable agent block: ${JSON.stringify(split.errors)}`);
  return split.input;
};

/** The v2 shape: the engine's keys inside `agent.claude`, anything else at agent level. */
const v2Input = (claude: Record<string, unknown>, rest: Record<string, unknown> = {}): AgentInput =>
  agentInput({ claude, ...rest });

/** The deprecated flat shape: the engine's keys sitting directly on `agent`. */
const legacyInput = (keys: Record<string, unknown>, rest: Record<string, unknown> = {}): AgentInput =>
  agentInput({ ...keys, ...rest });

/** A rule that holds in both shapes, with the field prefix each one reports under. */
interface Mode {
  mode: string;
  prefix: string;
  input: (keys: Record<string, unknown>, rest?: Record<string, unknown>) => AgentInput;
}
const MODES: Mode[] = [
  { mode: "v2", prefix: "agent.claude.", input: v2Input },
  { mode: "legacy", prefix: "agent.", input: legacyInput },
];

// The flat shape warns once per validation, and most fixtures here are flat, so
// the real log.warn would bury the suite's output in deprecation lines. Silenced
// for every test; the warning's own tests assert on this spy.
let warn: MockInstance<typeof log.warn>;
beforeEach(() => {
  warn = vi.spyOn(log, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("validateClaudeAgent", () => {
  it("rejects an unknown permission mode", () => {
    const r = validateClaudeAgent(agentInput({ permission_mode: "nope" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.permission_mode")).toBe(true);
  });

  it("resolves an oauth auth block", () => {
    const r = validateClaudeAgent(agentInput({ auth: { type: "oauth", token: "oat-1" } }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.auth).toEqual({ type: "oauth", token: "oat-1" });
  });

  it("resolves an api_key auth block", () => {
    const r = validateClaudeAgent(agentInput({ auth: { type: "api_key", token: "sk-1" } }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.auth).toEqual({ type: "api_key", token: "sk-1" });
  });

  it("falls back to CLAUDE_CODE_OAUTH_TOKEN ahead of ANTHROPIC_API_KEY", () => {
    const r = validateClaudeAgent(agentInput({}), {
      CLAUDE_CODE_OAUTH_TOKEN: "oat-env",
      ANTHROPIC_API_KEY: "sk-env",
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.auth).toEqual({ type: "oauth", token: "oat-env" });
  });

  it("resolves no auth when neither the manifest nor the env carries one", () => {
    const r = validateClaudeAgent(agentInput({}), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.auth).toBe(null);
  });

  it("rejects an auth type the engine does not accept", () => {
    const r = validateClaudeAgent(agentInput({ auth: { type: "chatgpt", token: "x" } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.auth.type")).toBe(true);
  });

  it("reports an auth error alongside an unrelated agent error in one result", () => {
    const r = validateClaudeAgent(agentInput({ auth: { type: "oauth" }, effort: "nope" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.map((e) => e.field).sort()).toEqual(["agent.auth.token", "agent.effort"]);
    }
  });

  it("resolves marketplace plugins into the enabled-plugins channel", () => {
    const r = validateClaudeAgent(
      agentInput({
        plugins: [{ name: "sp", marketplace: "obra/superpowers-marketplace", ref: "v1" }],
        auth: { type: "api_key", token: "sk" },
      }),
      {},
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Object.keys(r.agent.plugins.marketplaces)).toEqual(["superpowers-marketplace"]);
      expect(r.agent.plugins.enabledPlugins).toEqual({ "sp@superpowers-marketplace": true });
    }
  });

  it("rejects a pre-installed plugin path, which the wrapper cannot express", () => {
    const r = validateClaudeAgent(
      agentInput({ plugins: [{ path: "/opt/p" }], auth: { type: "api_key", token: "sk" } }),
      {},
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.field).toBe("agent.plugins[0].path");
  });

  it("accepts bypassPermissions as a permission mode", () => {
    const r = validateClaudeAgent(agentInput({ permission_mode: "bypassPermissions" }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.keys.permission_mode).toBe("bypassPermissions");
  });

  it("reports a bad plugin entry alongside other agent errors", () => {
    const r = validateClaudeAgent(agentInput({ model: 5, plugins: [{}] }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.some((e) => e.field === "agent.model")).toBe(true);
      expect(r.errors.some((e) => e.field.startsWith("agent.plugins["))).toBe(true);
    }
  });

  it("accepts a valid effort level", () => {
    const r = validateClaudeAgent(agentInput({ effort: "high" }), {});
    expect(r.ok).toBe(true);
  });

  it("rejects an unknown effort level", () => {
    const r = validateClaudeAgent(agentInput({ effort: "turbo" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.effort")).toBe(true);
  });

  it("accepts adaptive and disabled thinking", () => {
    for (const type of ["adaptive", "disabled"]) {
      const r = validateClaudeAgent(agentInput({ thinking: { type } }), {});
      expect(r.ok).toBe(true);
    }
  });

  it("accepts enabled thinking with a budget", () => {
    const r = validateClaudeAgent(agentInput({ thinking: { type: "enabled", budget_tokens: 2048 } }), {});
    expect(r.ok).toBe(true);
  });

  it("rejects an unknown thinking type", () => {
    const r = validateClaudeAgent(agentInput({ thinking: { type: "hard" } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.thinking")).toBe(true);
  });

  it("rejects non-object thinking", () => {
    const r = validateClaudeAgent(agentInput({ thinking: "adaptive" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.thinking")).toBe(true);
  });

  it("rejects enabled thinking without a numeric budget", () => {
    const r = validateClaudeAgent(agentInput({ thinking: { type: "enabled" } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.thinking.budget_tokens")).toBe(true);
  });

  it("rejects enabled thinking with a budget below 1024", () => {
    const r = validateClaudeAgent(agentInput({ thinking: { type: "enabled", budget_tokens: 500 } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.thinking.budget_tokens")).toBe(true);
  });

  it("rejects enabled thinking with a non-integer budget", () => {
    const r = validateClaudeAgent(agentInput({ thinking: { type: "enabled", budget_tokens: 1500.5 } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.thinking.budget_tokens")).toBe(true);
  });

  it("excludes auth from the raw keys passthrough, though agent.auth still carries it", () => {
    // keys is a raw-keys bag; auth carries a plaintext token, so a split that
    // stopped consuming `auth` would silently re-duplicate the credential.
    const r = validateClaudeAgent(
      agentInput({ model: "claude-opus-5", auth: { type: "api_key", token: "sk-1" } }),
      {},
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.agent.keys).not.toHaveProperty("auth");
      expect(r.agent.keys.model).toBe("claude-opus-5");
      expect(r.agent.auth).toEqual({ type: "api_key", token: "sk-1" });
    }
  });

  it("accepts a valid output_format and keeps it on keys", () => {
    const outputFormat = {
      type: "json_schema",
      schema: { type: "object", properties: { status: { type: "string" } } },
    };
    const r = validateClaudeAgent(agentInput({ output_format: outputFormat }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.keys.output_format).toEqual(outputFormat);
  });

  // A JSON Schema body is passed through verbatim — its keys are JSON Schema's
  // own vocabulary, so nothing here may rename them the way thinking's
  // budget_tokens -> budgetTokens is renamed.
  it("preserves a nested schema body exactly", () => {
    const schema = {
      type: "object",
      properties: {
        status: { type: "string", enum: ["completed", "blocked"] },
        documents_created: { type: "array", items: { type: "string" } },
      },
      required: ["status"],
      additionalProperties: false,
    };
    const r = validateClaudeAgent(agentInput({ output_format: { type: "json_schema", schema } }), {});
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect((r.agent.keys.output_format as Record<string, unknown>).schema).toEqual(schema);
    }
  });

  it.each([["a string", "nope"], ["an array", []], ["null", null]])(
    "rejects an output_format that is %s",
    (_label, value) => {
      const r = validateClaudeAgent(agentInput({ output_format: value }), {});
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.some((e) => e.field === "agent.output_format")).toBe(true);
    },
  );

  it("rejects an output_format type the SDK does not support", () => {
    const r = validateClaudeAgent(agentInput({ output_format: { type: "text", schema: {} } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.output_format")).toBe(true);
  });

  it("rejects an output_format with no type", () => {
    const r = validateClaudeAgent(agentInput({ output_format: { schema: { type: "object" } } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.output_format")).toBe(true);
  });

  // The likeliest real-world mistake: the wrapper key is written but the schema
  // itself is forgotten. An absent property reads as undefined, so this lands on
  // the same branch as an explicitly bad schema.
  it("rejects an output_format with no schema key at all", () => {
    const r = validateClaudeAgent(agentInput({ output_format: { type: "json_schema" } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.some((e) => e.field === "agent.output_format.schema")).toBe(true);
    }
  });

  it.each([["null", null], ["a string", "{}"], ["an array", []]])(
    "rejects an output_format whose schema is %s",
    (_label, schema) => {
      const r = validateClaudeAgent(
        agentInput({ output_format: { type: "json_schema", schema } }),
        {},
      );
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.errors.some((e) => e.field === "agent.output_format.schema")).toBe(true);
      }
    },
  );
});

describe("validateClaudeAgent: the agent.claude section", () => {
  it("reads the section and reports its errors under agent.claude.*", () => {
    const r = validateClaudeAgent(v2Input({ effort: "huge" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.field)).toEqual(["agent.claude.effort"]);
  });

  it("keeps the section's keys and does not flag the result legacy", () => {
    const r = validateClaudeAgent(v2Input({ model: "claude-opus-5", permission_mode: "plan" }), {});
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.agent.keys).toEqual({ model: "claude-opus-5", permission_mode: "plan" });
      expect(r.agent.legacy).toBe(false);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it("rejects a key the section does not define", () => {
    const r = validateClaudeAgent(v2Input({ nonsense: 1 }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toContainEqual({
        field: "agent.claude.nonsense",
        reason: "is not a claude setting",
      });
    }
  });

  // auth is an agent-level key the split lifts out; nested in the section it
  // would otherwise ride along in `keys` as a second, plaintext copy of the token.
  it("rejects auth nested inside the section", () => {
    const r = validateClaudeAgent(v2Input({ auth: { type: "api_key", token: "sk-nested" } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toContainEqual({
        field: "agent.claude.auth",
        reason: "is not a claude setting",
      });
    }
  });

  it("rejects flat keys sent alongside a section", () => {
    const r = validateClaudeAgent(agentInput({ claude: {}, permission_mode: "plan" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([{ field: "agent.permission_mode", reason: "belongs in agent.claude" }]);
    }
  });

  it("reports plugin errors under the section path", () => {
    const r = validateClaudeAgent(v2Input({ plugins: [{ path: "/opt/p" }] }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.field).toBe("agent.claude.plugins[0].path");
  });

  it("carries an explicit interactions block through", () => {
    const r = validateClaudeAgent(v2Input({}, { interactions: { mode: "ask" } }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.interactions).toEqual({ mode: "ask" });
  });
});

describe("validateClaudeAgent: the deprecated flat shape", () => {
  it("reads the flat keys, flags the result legacy, and warns once with the key list", () => {
    const r = validateClaudeAgent(legacyInput({ model: "claude-opus-5", permission_mode: "plan" }), {});
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.agent.keys).toEqual({ model: "claude-opus-5", permission_mode: "plan" });
      expect(r.agent.legacy).toBe(true);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "agent block uses the deprecated flat claude shape; move these keys into agent.claude",
      { keys: ["model", "permission_mode"] },
    );
  });

  it("stays quiet when the block carries no flat keys at all", () => {
    const r = validateClaudeAgent(legacyInput({}, { auth: { type: "api_key", token: "sk-1" } }), {});
    expect(r.ok).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("translates permission_mode bypassPermissions into interactions allow-all", () => {
    const r = validateClaudeAgent(legacyInput({ permission_mode: "bypassPermissions" }), {});
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.agent.interactions).toEqual({ mode: "allow-all" });
      expect(r.agent.keys.permission_mode).toBe("bypassPermissions");
    }
  });

  // Review Focus 2: today's boot manifest. Only bypassPermissions translates —
  // every other mode keeps working exactly as it did, with no interactions set.
  it("leaves permission_mode plan as plan, with no interactions", () => {
    const r = validateClaudeAgent(legacyInput({ permission_mode: "plan" }), {});
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.agent.keys.permission_mode).toBe("plan");
      expect(r.agent.interactions).toBeUndefined();
    }
  });

  it("does not overwrite an interactions block the caller sent", () => {
    const r = validateClaudeAgent(
      legacyInput({ permission_mode: "bypassPermissions" }, { interactions: { mode: "auto" } }),
      {},
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.interactions).toEqual({ mode: "auto" });
  });

  it("rejects a flat key that is not a claude setting", () => {
    const r = validateClaudeAgent(legacyInput({ foo: 1 }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual([{ field: "agent.foo", reason: "is not a claude setting" }]);
  });
});

describe.each(MODES)("validateClaudeAgent: $mode", ({ prefix, input }) => {
  it("rejects a non-bypass permission_mode under interactions allow-all", () => {
    const r = validateClaudeAgent(input({ permission_mode: "plan" }, { interactions: { mode: "allow-all" } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toContainEqual({
        field: `${prefix}permission_mode`,
        reason: "must be bypassPermissions (or absent) under interactions.mode allow-all",
      });
    }
  });

  // "ask me" and bypassPermissions is the one combination the wrapper does not
  // catch: applyAllowAll only runs under allow-all, so this boots happily and
  // the agent the caller asked to be consulted is never consulted.
  it("rejects bypassPermissions under interactions ask", () => {
    const r = validateClaudeAgent(input({ permission_mode: "bypassPermissions" }, { interactions: { mode: "ask" } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toContainEqual({
        field: `${prefix}permission_mode`,
        reason: "must be one of acceptEdits/dontAsk/plan (or absent) under interactions.mode ask",
      });
    }
  });

  it("accepts every other permission_mode under interactions ask", () => {
    for (const permission_mode of ["acceptEdits", "dontAsk", "plan"]) {
      const r = validateClaudeAgent(input({ permission_mode }, { interactions: { mode: "ask" } }), {});
      expect(r.ok).toBe(true);
    }
  });

  // auto is deliberately left alone: it means "nobody is asked, the engine's
  // own permission configuration decides", so bypassPermissions is a coherent
  // thing to pair with it.
  it("accepts bypassPermissions under interactions auto", () => {
    const r = validateClaudeAgent(input({ permission_mode: "bypassPermissions" }, { interactions: { mode: "auto" } }), {});
    expect(r.ok).toBe(true);
  });

  it("accepts allow-all with bypassPermissions, and with no permission_mode at all", () => {
    for (const keys of [{ permission_mode: "bypassPermissions" }, {}]) {
      const r = validateClaudeAgent(input(keys, { interactions: { mode: "allow-all" } }), {});
      expect(r.ok).toBe(true);
    }
  });

  // Every one of these used to validate, answer 202, and then be dropped by
  // build.ts's typeof/Array.isArray forwarding: a wrong-typed system prompt
  // booted an agent without the Throng prompt at all, and a typo'd
  // disallowed_tools booted one with no deny list.
  it.each([
    ["system_prompt_append", 123, "must be a string"],
    ["custom_system_prompt", { text: "x" }, "must be a string"],
    ["allowed_tools", "Bash", "must be a list of strings"],
    ["allowed_tools", [1], "must be a list of strings"],
    ["disallowed_tools", "Bash", "must be a list of strings"],
    ["disallowed_tools", [null], "must be a list of strings"],
    ["max_turns", "5", "must be a number"],
    ["max_turns", null, "must be a number"],
  ])("rejects a wrong-typed %s (%j)", (key, value, reason) => {
    const r = validateClaudeAgent(input({ [key]: value }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContainEqual({ field: `${prefix}${key}`, reason });
  });

  it("accepts the well-typed forms of those keys", () => {
    const r = validateClaudeAgent(
      input({ system_prompt_append: "x", allowed_tools: [], disallowed_tools: ["Bash"], max_turns: 5 }),
      {},
    );
    expect(r.ok).toBe(true);
  });

  it("rejects system_prompt_append together with custom_system_prompt", () => {
    const r = validateClaudeAgent(input({ system_prompt_append: "a", custom_system_prompt: "b" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toContainEqual({
        field: `${prefix}custom_system_prompt`,
        reason: "cannot be combined with system_prompt_append",
      });
    }
  });
});
