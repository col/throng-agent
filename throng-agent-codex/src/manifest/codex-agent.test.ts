import { describe, expect, it } from "vitest";
import { splitAgentBlock, type AgentInput } from "@throng/agent-core";
import {
  APPROVAL_POLICIES,
  REASONING_EFFORTS,
  SANDBOX_MODES,
  WEB_SEARCH_MODES,
  validateCodexAgent,
} from "./codex-agent.js";

// Core splits the `agent` block before any adapter sees it, so the fixtures below
// are written as the block a caller sends and run through the real split — which
// keeps them honest about what the validator is actually handed.
const agentInput = (agent: Record<string, unknown>): AgentInput => {
  const split = splitAgentBlock({ platform: "codex", ...agent }, "codex", ["claude", "codex"]);
  if (!split.ok) throw new Error(`not a splittable agent block: ${JSON.stringify(split.errors)}`);
  return split.input;
};

/** The only shape Codex accepts: its keys inside `agent.codex`, the shared ones at agent level. */
const codexInput = (section: Record<string, unknown>, extra: Record<string, unknown> = {}): AgentInput =>
  agentInput({ codex: section, ...extra });

/** `model` is required, so fixtures about another key still have to carry one. */
const MODEL = "gpt-5-codex";

describe("validateCodexAgent: the agent.codex section", () => {
  it("requires agent.codex", () => {
    const r = validateCodexAgent(agentInput({}), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual([{ field: "agent.codex", reason: "is required" }]);
  });

  // Review Focus 1: an explicit null is a present value of the wrong type, not
  // an absent section. Core decides that, before the adapter is reached, so the
  // pin lives on the split the adapter is fed by.
  it("rejects a null section", () => {
    const split = splitAgentBlock({ platform: "codex", auth: undefined, codex: null }, "codex", [
      "claude",
      "codex",
    ]);
    expect(split.ok).toBe(false);
    if (!split.ok) expect(split.errors).toEqual([{ field: "agent.codex", reason: "must be an object" }]);
  });

  // Codex shipped after the v2 block, so there is no flat shape to keep working:
  // a key at agent level is a caller writing Claude's shape out of habit, and
  // ignoring it would boot an agent configured with none of what it asked for.
  it("rejects legacy flat keys", () => {
    const r = validateCodexAgent(
      agentInput({ codex: { model: MODEL }, system_prompt_append: "x", effort: "high" }),
      {},
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([
        { field: "agent.system_prompt_append", reason: "codex settings belong in agent.codex" },
        { field: "agent.effort", reason: "codex settings belong in agent.codex" },
      ]);
    }
  });

  it("rejects an unknown section key", () => {
    const r = validateCodexAgent(codexInput({ model: MODEL, foo: 1 }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([{ field: "agent.codex.foo", reason: "is not a codex setting" }]);
    }
  });

  // auth is an agent-level key the split lifts out of the block; nested in the
  // section it would otherwise ride into the resolved payload as a second,
  // long-lived plaintext copy of the token.
  it("rejects auth nested inside the section", () => {
    const r = validateCodexAgent(
      codexInput({ model: MODEL, auth: { type: "api_key", token: "sk-nested" } }),
      {},
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([{ field: "agent.codex.auth", reason: "is not a codex setting" }]);
    }
  });

  it("keeps the validated section on the resolved agent", () => {
    const r = validateCodexAgent(codexInput({ model: MODEL, web_search_mode: "live" }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.section).toEqual({ model: MODEL, web_search_mode: "live" });
  });
});

describe("validateCodexAgent: model", () => {
  it("requires model", () => {
    const r = validateCodexAgent(codexInput({}), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([{ field: "agent.codex.model", reason: "must be a non-empty string" }]);
    }
  });

  it.each([5, "", "   ", null])("rejects model %j", (model) => {
    const r = validateCodexAgent(codexInput({ model }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toContainEqual({
        field: "agent.codex.model",
        reason: "must be a non-empty string",
      });
    }
  });
});

describe("validateCodexAgent: model_reasoning_effort", () => {
  it.each(REASONING_EFFORTS)("accepts effort %s", (effort) => {
    const r = validateCodexAgent(codexInput({ model: MODEL, model_reasoning_effort: effort }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.section.model_reasoning_effort).toBe(effort);
  });

  // Review Focus 4: throngx lowercases before it sends, so a mixed-case value is
  // a caller bug worth surfacing rather than a spelling to quietly fix up.
  it.each(["High", "xtra", 3])("rejects effort %j without normalising", (effort) => {
    const r = validateCodexAgent(codexInput({ model: MODEL, model_reasoning_effort: effort }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([
        {
          field: "agent.codex.model_reasoning_effort",
          reason: "must be one of none/minimal/low/medium/high/xhigh/max/ultra",
        },
      ]);
    }
  });
});

describe("validateCodexAgent: web_search_mode", () => {
  it.each(WEB_SEARCH_MODES)("accepts web_search_mode %s", (mode) => {
    const r = validateCodexAgent(codexInput({ model: MODEL, web_search_mode: mode }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.section.web_search_mode).toBe(mode);
  });

  it("rejects web_search_mode nope", () => {
    const r = validateCodexAgent(codexInput({ model: MODEL, web_search_mode: "nope" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([
        { field: "agent.codex.web_search_mode", reason: "must be one of disabled/cached/live" },
      ]);
    }
  });
});

describe("validateCodexAgent: developer_instructions", () => {
  it("drops a blank developer_instructions and keeps a trimmed one", () => {
    const kept = validateCodexAgent(
      codexInput({ model: MODEL, developer_instructions: "  be brief  " }),
      {},
    );
    expect(kept.ok).toBe(true);
    if (kept.ok) expect(kept.agent.section.developer_instructions).toBe("be brief");

    // Codex refuses a blank developer instruction at boot, so a whitespace-only
    // value is dropped here rather than stored as "" and failed on later.
    const blank = validateCodexAgent(codexInput({ model: MODEL, developer_instructions: "   " }), {});
    expect(blank.ok).toBe(true);
    if (blank.ok) expect(blank.agent.section).not.toHaveProperty("developer_instructions");
  });

  it("rejects a non-string developer_instructions", () => {
    const r = validateCodexAgent(codexInput({ model: MODEL, developer_instructions: 7 }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([
        { field: "agent.codex.developer_instructions", reason: "must be a string" },
      ]);
    }
  });
});

describe("validateCodexAgent: sandbox_mode and approval_policy", () => {
  it.each(SANDBOX_MODES)("accepts sandbox_mode %s", (mode) => {
    const r = validateCodexAgent(codexInput({ model: MODEL, sandbox_mode: mode }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.section.sandbox_mode).toBe(mode);
  });

  it("rejects an unknown sandbox_mode", () => {
    const r = validateCodexAgent(codexInput({ model: MODEL, sandbox_mode: "nope" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([
        {
          field: "agent.codex.sandbox_mode",
          reason: "must be one of read-only/workspace-write/danger-full-access",
        },
      ]);
    }
  });

  it.each(APPROVAL_POLICIES)("accepts approval_policy %s", (policy) => {
    const r = validateCodexAgent(codexInput({ model: MODEL, approval_policy: policy }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.section.approval_policy).toBe(policy);
  });

  // a2a-codex >= 2 refuses these when the agent starts, so accepting them here
  // would turn a 400 on initialise into a boot failure after `booting`.
  it.each(["untrusted", "on-request"])("rejects approval_policy %s, which a2a-codex refuses", (policy) => {
    const r = validateCodexAgent(codexInput({ model: MODEL, approval_policy: policy }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([
        { field: "agent.codex.approval_policy", reason: "must be one of never/on-failure" },
      ]);
    }
  });
});

describe("validateCodexAgent: network_access_enabled and additional_directories", () => {
  it.each([true, false])("accepts network_access_enabled %j", (enabled) => {
    const r = validateCodexAgent(codexInput({ model: MODEL, network_access_enabled: enabled }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.section.network_access_enabled).toBe(enabled);
  });

  it("rejects a non-boolean network_access_enabled", () => {
    const r = validateCodexAgent(codexInput({ model: MODEL, network_access_enabled: "yes" }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([
        { field: "agent.codex.network_access_enabled", reason: "must be a boolean" },
      ]);
    }
  });

  it("accepts a list of directories", () => {
    const r = validateCodexAgent(
      codexInput({ model: MODEL, additional_directories: ["/work/a", "/work/b"] }),
      {},
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.section.additional_directories).toEqual(["/work/a", "/work/b"]);
  });

  // Review Focus 3: a non-string entry would reach a2a-codex as a path and fail
  // there, long after initialise answered 202.
  it.each([
    { case: "a non-string entry", dirs: ["/work/a", 3] },
    { case: "a blank entry", dirs: ["/work/a", "  "] },
    { case: "a bare string", dirs: "/work/a" },
  ])("rejects additional_directories with $case", ({ dirs }) => {
    const r = validateCodexAgent(codexInput({ model: MODEL, additional_directories: dirs }), {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([
        {
          field: "agent.codex.additional_directories",
          reason: "must be a list of non-empty strings",
        },
      ]);
    }
  });
});

describe("validateCodexAgent: interactions", () => {
  it("carries interactions onto the resolved agent", () => {
    const r = validateCodexAgent(codexInput({ model: MODEL }, { interactions: { mode: "ask" } }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.interactions).toEqual({ mode: "ask" });
  });

  it("leaves interactions undefined when the caller sent none", () => {
    const r = validateCodexAgent(codexInput({ model: MODEL }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.interactions).toBeUndefined();
  });

  // a2a-codex's allow-all path sets the sandbox wide open itself; a narrower
  // sandbox in the manifest is a caller who thinks it got both.
  it("rejects sandbox_mode workspace-write under allow-all", () => {
    const r = validateCodexAgent(
      codexInput({ model: MODEL, sandbox_mode: "workspace-write" }, { interactions: { mode: "allow-all" } }),
      {},
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([
        {
          field: "agent.codex.sandbox_mode",
          reason: "must be danger-full-access (or absent) under interactions.mode allow-all",
        },
      ]);
    }
  });

  it("rejects network_access_enabled false under allow-all", () => {
    const r = validateCodexAgent(
      codexInput(
        { model: MODEL, network_access_enabled: false },
        { interactions: { mode: "allow-all" } },
      ),
      {},
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toEqual([
        {
          field: "agent.codex.network_access_enabled",
          reason: "must be true (or absent) under interactions.mode allow-all",
        },
      ]);
    }
  });

  it("accepts sandbox_mode danger-full-access and network true under allow-all", () => {
    const r = validateCodexAgent(
      codexInput(
        { model: MODEL, sandbox_mode: "danger-full-access", network_access_enabled: true },
        { interactions: { mode: "allow-all" } },
      ),
      {},
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.agent.section.sandbox_mode).toBe("danger-full-access");
      expect(r.agent.section.network_access_enabled).toBe(true);
    }
  });

  it("accepts an absent sandbox_mode and network_access_enabled under allow-all", () => {
    const r = validateCodexAgent(
      codexInput({ model: MODEL }, { interactions: { mode: "allow-all" } }),
      {},
    );
    expect(r.ok).toBe(true);
  });

  it("accepts workspace-write when interactions is absent", () => {
    const r = validateCodexAgent(codexInput({ model: MODEL, sandbox_mode: "workspace-write" }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.section.sandbox_mode).toBe("workspace-write");
  });
});

describe("validateCodexAgent: auth", () => {
  it("resolves an api_key auth block, short-circuiting the environment", () => {
    const r = validateCodexAgent(
      codexInput({ model: MODEL }, { auth: { type: "api_key", token: "sk-in" } }),
      { OPENAI_API_KEY: "sk-env" },
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.auth).toEqual({ type: "api_key", token: "sk-in" });
  });

  it("falls back to OPENAI_API_KEY", () => {
    const r = validateCodexAgent(codexInput({ model: MODEL }), { OPENAI_API_KEY: "sk-env" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.auth).toEqual({ type: "api_key", token: "sk-env" });
  });

  it("resolves no auth when neither the manifest nor the env carries one", () => {
    const r = validateCodexAgent(codexInput({ model: MODEL }), {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.agent.auth).toBe(null);
  });

  it("rejects type oauth, which Codex does not accept", () => {
    const r = validateCodexAgent(
      codexInput({ model: MODEL }, { auth: { type: "oauth", token: "oat" } }),
      {},
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.auth.type")).toBe(true);
  });

  it("rejects a blank token", () => {
    const r = validateCodexAgent(
      codexInput({ model: MODEL }, { auth: { type: "api_key", token: "" } }),
      {},
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.auth.token")).toBe(true);
  });

  it("reports an auth error alongside a section error in one result", () => {
    const r = validateCodexAgent(
      codexInput({ model: MODEL, sandbox_mode: "nope" }, { auth: { type: "api_key" } }),
      {},
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.map((e) => e.field).sort()).toEqual(["agent.auth.token", "agent.codex.sandbox_mode"]);
    }
  });
});
