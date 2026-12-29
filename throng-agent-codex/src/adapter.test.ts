import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RESERVED_ENV_KEYS, log, type AgentInput, type Manifest } from "@throng/agent-core";
import { CodexEngineAdapter } from "./adapter.js";
import { CODEX_AUTH_ALSO_SCRUB, CODEX_AUTH_SCHEMES } from "./config/credentials.js";
import type { ResolvedCodexAgent } from "./manifest/codex-agent.js";

// assertNoCodexCredentialOnDisk (run for real by injectCredentials) resolves
// its default codex home through node:os's homedir(). Mocking homedir() to
// track process.env.HOME makes the redirection below independent of which pool
// vitest runs in: under today's default (`forks`) a worker is a child process,
// so assigning process.env.HOME reaches the native environment and homedir()
// would follow it anyway — but under `pool: "threads"` a worker's process.env
// is a JS-side copy that native calls never observe, and these tests would
// silently read the developer's real ~/.codex instead of the temp HOME they
// create. The mock is what keeps that choice from mattering.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => process.env.HOME as string };
});

// Mock a2a-codex to avoid dependency on the actual createA2AServer implementation.
vi.mock("a2a-codex", async (importOriginal) => {
  const actual = await importOriginal<typeof import("a2a-codex")>();
  return { ...actual, createA2AServer: vi.fn().mockResolvedValue({}) };
});

// Derived, not hand-maintained, so it can't drift from what applyAuth actually touches.
const CREDENTIAL_VARS = [...CODEX_AUTH_SCHEMES.map((s) => s.env), ...CODEX_AUTH_ALSO_SCRUB];

/** A manifest carrying nothing but what injectCredentials reads. */
const manifestWith = (auth: { type: string; token: string } | null) =>
  ({
    platform: "codex",
    agent: { section: { model: "gpt-5-codex" }, auth, interactions: undefined },
  }) as unknown as Manifest<ResolvedCodexAgent>;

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
    // HOME and CODEX_HOME are managed the same way and HOME repointed at an
    // empty temp dir, so the on-disk guard sees a home this test owns rather
    // than whatever login this machine happens to have saved.
    const MANAGED = [...CREDENTIAL_VARS, "HOME", "CODEX_HOME"];
    let saved: Record<string, string | undefined>;
    beforeEach(() => {
      saved = Object.fromEntries(MANAGED.map((n) => [n, process.env[n]]));
      for (const n of MANAGED) delete process.env[n];
      process.env.HOME = mkdtempSync(join(tmpdir(), "codex-adapter-"));
    });
    afterEach(() => {
      for (const n of MANAGED) {
        const v = saved[n];
        if (v === undefined) delete process.env[n];
        else process.env[n] = v;
      }
    });

    it("sets OPENAI_API_KEY from agent.auth, overwriting an ambient value", () => {
      process.env.OPENAI_API_KEY = "sk-ambient";
      new CodexEngineAdapter().injectCredentials(manifestWith({ type: "api_key", token: "sk-c" }));
      expect(process.env.OPENAI_API_KEY).toBe("sk-c");
    });

    it("leaves an ambient key alone when no auth was resolved", () => {
      process.env.OPENAI_API_KEY = "sk-ambient";
      new CodexEngineAdapter().injectCredentials(manifestWith(null));
      expect(process.env.OPENAI_API_KEY).toBe("sk-ambient");
    });

    it("scrubs an ambient CODEX_API_KEY when applying the api key", () => {
      // CODEX_API_KEY outranks the OPENAI_API_KEY we inject in a2a-codex's
      // fallbackApiKey, so leaving it in place would bill the wrong account.
      process.env.CODEX_API_KEY = "sk-ambient-codex";
      new CodexEngineAdapter().injectCredentials(manifestWith({ type: "api_key", token: "sk-c" }));
      expect(process.env.OPENAI_API_KEY).toBe("sk-c");
      expect(process.env.CODEX_API_KEY).toBeUndefined();
    });

    it("scrubs CODEX_API_KEY even when no auth was resolved", () => {
      // It is never a credential Throng chose, so it goes whether or not
      // anything was selected.
      process.env.CODEX_API_KEY = "sk-ambient-codex";
      new CodexEngineAdapter().injectCredentials(manifestWith(null));
      expect(process.env.CODEX_API_KEY).toBeUndefined();
    });

    it("refuses to inject when ~/.codex/auth.json exists", () => {
      const home = process.env.HOME as string;
      mkdirSync(join(home, ".codex"));
      writeFileSync(join(home, ".codex", "auth.json"), "{}");
      process.env.CODEX_API_KEY = "sk-ambient-codex";
      expect(() =>
        new CodexEngineAdapter().injectCredentials(manifestWith({ type: "api_key", token: "sk-c" })),
      ).toThrow(join(home, ".codex", "auth.json"));
      // The guard runs before applyAuth, so the environment is left exactly as
      // it was rather than half-scrubbed.
      expect(process.env.OPENAI_API_KEY).toBeUndefined();
      expect(process.env.CODEX_API_KEY).toBe("sk-ambient-codex");
    });
  });

  describe("createA2AServer", () => {
    it("logs the developer instructions length, never the text", async () => {
      const infoSpy = vi.spyOn(log, "info");
      try {
        const adapter = new CodexEngineAdapter();
        const config = {
          codex: {
            developerInstructions: "abc",
            sandboxMode: undefined,
            approvalPolicy: undefined,
            webSearchMode: undefined,
          },
          interactions: undefined,
        } as unknown as Parameters<CodexEngineAdapter["createA2AServer"]>[0];
        await adapter.createA2AServer(config);
        expect(infoSpy).toHaveBeenCalledWith(
          "starting Codex A2A server",
          expect.objectContaining({ developerInstructionsChars: 3 }),
        );
        expect(JSON.stringify(infoSpy.mock.calls)).not.toContain("abc");
      } finally {
        infoSpy.mockRestore();
      }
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

  // The names that decide which credential Codex finds and where it sends it:
  // CODEX_API_KEY outranks the injected key, CODEX_HOME moves the directory the
  // on-disk guard just cleared, and OPENAI_BASE_URL redirects the API host.
  it.each(["CODEX_API_KEY", "CODEX_HOME", "OPENAI_BASE_URL"])("reserves %s", (name) => {
    expect(RESERVED_ENV_KEYS.has(name)).toBe(true);
  });
});
