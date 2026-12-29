import { describe, expect, it } from "vitest";
import { splitAgentBlock, type AgentInput } from "@throng/agent-core";
import { validateCodexAgent } from "./codex-agent.js";

// Core splits the `agent` block before any adapter sees it, so the fixtures below
// are written as the block a caller sends and run through the real split — which
// keeps them honest about what the validator is actually handed.
const agentInput = (agent: Record<string, unknown>): AgentInput => {
  const split = splitAgentBlock({ platform: "codex", ...agent }, "codex", ["claude", "codex"]);
  if (!split.ok) throw new Error(`not a splittable agent block: ${JSON.stringify(split.errors)}`);
  return split.input;
};

describe("validateCodexAgent", () => {
  it("resolves an api_key auth block, short-circuiting the environment", () => {
    const r = validateCodexAgent(agentInput({ auth: { type: "api_key", token: "sk-in" } }), {
      OPENAI_API_KEY: "sk-env",
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.auth).toEqual({ type: "api_key", token: "sk-in" });
  });

  it("falls back to OPENAI_API_KEY", () => {
    const r = validateCodexAgent(agentInput({}), { OPENAI_API_KEY: "sk-env" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.auth).toEqual({ type: "api_key", token: "sk-env" });
  });

  it("resolves no auth when neither the manifest nor the env carries one", () => {
    const r = validateCodexAgent(agentInput({}), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.auth).toBe(null);
  });

  it("rejects type oauth, which Codex does not accept", () => {
    const r = validateCodexAgent(agentInput({ auth: { type: "oauth", token: "oat" } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.auth.type")).toBe(true);
  });

  it("rejects a blank token", () => {
    const r = validateCodexAgent(agentInput({ auth: { type: "api_key", token: "" } }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.auth.token")).toBe(true);
  });

  it("rejects a non-string model", () => {
    const r = validateCodexAgent(agentInput({ model: 5 }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.model")).toBe(true);
  });

  it("rejects an unknown sandbox_mode", () => {
    const r = validateCodexAgent(agentInput({ sandbox_mode: "nope" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.sandbox_mode")).toBe(true);
  });

  it("accepts a valid sandbox_mode", () => {
    const r = validateCodexAgent(agentInput({ sandbox_mode: "workspace-write" }), {});
    expect(r.ok).toBe(true);
  });

  it("rejects an unknown approval_policy", () => {
    const r = validateCodexAgent(agentInput({ approval_policy: "always" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.approval_policy")).toBe(true);
  });

  it("accepts a valid approval_policy", () => {
    const r = validateCodexAgent(agentInput({ approval_policy: "never" }), {});
    expect(r.ok).toBe(true);
    expect(validateCodexAgent(agentInput({ approval_policy: "on-failure" }), {}).ok).toBe(true);
  });

  // a2a-codex >= 2 refuses these when the agent starts, so accepting them here
  // would turn a 400 on initialise into a boot failure after `booting`.
  it.each(["untrusted", "on-request"])("rejects approval_policy %s, which a2a-codex refuses", (policy) => {
    const r = validateCodexAgent(agentInput({ approval_policy: policy }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toContainEqual({ field: "agent.approval_policy", reason: "must be one of never/on-failure" });
    }
  });

  it("passes unknown agent keys through", () => {
    const r = validateCodexAgent(agentInput({ nonsense: true, model: "o4-mini" }), {});
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.agent.keys.nonsense).toBe(true);
      expect(r.agent.keys.model).toBe("o4-mini");
    }
  });

  it("excludes auth from the raw keys passthrough, though agent.auth still carries it", () => {
    // keys is a raw-keys bag; auth carries a plaintext token, so a split that
    // stopped consuming `auth` would silently re-duplicate the credential.
    const r = validateCodexAgent(
      agentInput({ model: "o4-mini", auth: { type: "api_key", token: "sk-1" } }),
      {},
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.agent.keys).not.toHaveProperty("auth");
      expect(r.agent.keys.model).toBe("o4-mini");
      expect(r.agent.auth).toEqual({ type: "api_key", token: "sk-1" });
    }
  });
});
