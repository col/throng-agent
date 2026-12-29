import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RESERVED_ENV_KEYS, type AgentInput, type Manifest } from "@throng/agent-core";
import { CodexEngineAdapter } from "./adapter.js";
import { CODEX_AUTH_SCHEMES } from "./config/credentials.js";
import type { ResolvedCodexAgent } from "./manifest/codex-agent.js";

// Derived, not hand-maintained, so it can't drift from what applyAuth actually touches.
const CREDENTIAL_VARS = CODEX_AUTH_SCHEMES.map((s) => s.env);

describe("CodexEngineAdapter", () => {
  // Core owns the agent-block shape checks and hands every adapter an already
  // split AgentInput, so what is left to pin here is only that the class routes
  // validateAgent to the Codex block validator rather than accepting anything.
  it("validateAgent delegates to the Codex agent-block validator", () => {
    const input: AgentInput = {
      platform: "codex",
      auth: undefined,
      interactions: undefined,
      section: undefined,
      legacy: { sandbox_mode: "nope" },
    };
    const r = new CodexEngineAdapter().validateAgent(input, {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.sandbox_mode")).toBe(true);
  });

  describe("injectCredentials", () => {
    // applyAuth deletes keys, not just sets them, so each test starts from a clean
    // slate (a leaked deletion would otherwise leak as a silent absence into
    // whichever file vitest's worker runs next) and the whole set is restored.
    let saved: Record<string, string | undefined>;
    beforeEach(() => {
      saved = Object.fromEntries(CREDENTIAL_VARS.map((n) => [n, process.env[n]]));
      for (const n of CREDENTIAL_VARS) delete process.env[n];
    });
    afterEach(() => {
      for (const n of CREDENTIAL_VARS) {
        const v = saved[n];
        if (v === undefined) delete process.env[n];
        else process.env[n] = v;
      }
    });

    it("sets OPENAI_API_KEY from agent.auth, overwriting an ambient value", () => {
      process.env.OPENAI_API_KEY = "sk-ambient";
      new CodexEngineAdapter().injectCredentials({
        platform: "codex",
        agent: {
          section: { model: "gpt-5-codex" },
          auth: { type: "api_key", token: "sk-c" },
          interactions: undefined,
        },
      } as unknown as Manifest<ResolvedCodexAgent>);
      expect(process.env.OPENAI_API_KEY).toBe("sk-c");
    });

    it("leaves an ambient key alone when no auth was resolved", () => {
      process.env.OPENAI_API_KEY = "sk-ambient";
      new CodexEngineAdapter().injectCredentials({
        platform: "codex",
        agent: { section: { model: "gpt-5-codex" }, auth: null, interactions: undefined },
      } as unknown as Manifest<ResolvedCodexAgent>);
      expect(process.env.OPENAI_API_KEY).toBe("sk-ambient");
    });
  });
});

// Core lists the credential names literally because it cannot import this
// package. If a scheme is added here and not there, a project's `env` could set
// the new credential and rebill the run, so the set is pinned from this side.
describe("RESERVED_ENV_KEYS", () => {
  it.each(CREDENTIAL_VARS)("reserves the credential variable %s", (name) => {
    expect(RESERVED_ENV_KEYS.has(name)).toBe(true);
  });
});
