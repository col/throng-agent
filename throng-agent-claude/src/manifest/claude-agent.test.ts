import { describe, expect, it } from "vitest";
import { splitAgentBlock, type AgentInput } from "@throng/agent-core";
import { validateClaudeAgent } from "./claude-agent.js";

// Core splits the `agent` block before any adapter sees it, so the fixtures below
// are written as the block a caller sends and run through the real split — which
// keeps them honest about what the validator is actually handed.
const agentInput = (agent: Record<string, unknown>): AgentInput => {
  const split = splitAgentBlock({ platform: "claude", ...agent }, "claude", ["claude", "codex"]);
  if (!split.ok) throw new Error(`not a splittable agent block: ${JSON.stringify(split.errors)}`);
  return split.input;
};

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
