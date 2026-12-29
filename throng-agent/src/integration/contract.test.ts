import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { log, validate } from "@throng/agent-core";
import { createRegistry } from "../registry.js";

// The three fixtures are a cross-repo contract: throngx copies them verbatim
// and pins its manifest builder against them. These tests pin what this side
// does with exactly those bytes, so a change to either side shows up as a
// failure in both repos' suites.
const fixture = (name: string): Record<string, any> =>
  JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));

const WORKDIR = "/home/user/workspace/app";
// The sibling directory core downloads attachments into; `build` below passes
// it exactly when the fixture carries attachments, as task-run does.
const ATTACHMENTS = "/home/user/workspace/attachments";

/** Every top-level key the control plane sends. A fixture missing one of these
 *  is a fixture the other repo could copy and quietly under-build from. */
const MANIFEST_KEYS = [
  "repos",
  "setup_commands",
  "credentials",
  "user_identity",
  "attachments",
  "mcp_servers",
  "env",
  "secrets",
  "agent",
];
// What the fixtures' single plugin entry resolves to: id from marketplace_id,
// repo from marketplace, ref from ref.
const MARKETPLACES = {
  "superpowers-marketplace": {
    source: { source: "github", repo: "obra/superpowers-marketplace", ref: "main" },
  },
};

// validate() + the adapter's own buildAgentConfig, the pair boot runs. The
// config comes back loosely typed: each engine's AgentConfig is its own type.
// The validated manifest comes back too: half of what a fixture pins (the
// credential, the commit identity, the setup commands, the attachments) is
// consumed by core's boot rather than by the engine config, so it is only
// observable there.
function build(input: unknown): { manifest: Record<string, any>; cfg: Record<string, any> } {
  const r = validate(input, createRegistry());
  if (!r.ok) throw new Error(`fixture did not validate: ${JSON.stringify(r.errors)}`);
  // Derived from the fixture, exactly as task-run.ts derives it from a real
  // manifest: no attachments, no attachments directory. Hard-coding it here
  // instead would let a fixture lose its `attachments` array with every
  // additionalDirectories assertion below still passing.
  const extraDirs = (r.manifest.attachments ?? []).length > 0 ? [ATTACHMENTS] : [];
  return {
    manifest: r.manifest as unknown as Record<string, any>,
    cfg: r.adapter.buildAgentConfig(r.manifest, WORKDIR, extraDirs) as Record<string, any>,
  };
}

/**
 * The half of the contract that is the same in all three fixtures and is not
 * part of the `agent` block: the clone credential, the commit identity, the
 * setup commands, the attachment and the MCP bearer token. Each is a key the
 * control plane must keep sending — without `credentials` there is no token,
 * no clone and no push; without the `Authorization` header the throng MCP
 * server answers 401 — so each gets an assertion that fails if it is dropped.
 */
function expectSharedContract(manifest: Record<string, any>, cfg: Record<string, any>): void {
  expect(manifest.repos[0]).toMatchObject({ url: "https://github.com/acme/app", primary: true });
  expect(manifest.credentials?.url).toBe("https://throng.example/api/credentials");
  expect(manifest.user_identity.email).toBe("agent@throng.dev");
  expect(manifest.setup_commands).toEqual(["npm ci"]);
  expect(manifest.attachments[0].filename).toBe("brief.pdf");
  expect(cfg.mcp.throng.url).toMatch(/\/mcp$/);
  expect(cfg.mcp.throng.headers.Authorization).toMatch(/^Bearer /);
}

function errorFields(input: unknown): string[] {
  const r = validate(input, createRegistry());
  if (r.ok) throw new Error("expected the manifest to be rejected");
  return r.errors.map((e) => e.field);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("manifest contract fixtures", () => {
  it("v2 claude: validates and yields allow-all, project settingSources, plugins and the prompt", () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    const { cfg, manifest } = build(fixture("manifest-v2-claude.json"));
    expectSharedContract(manifest, cfg);

    // interactions passes through verbatim; the wrapper's applyAllowAll acts on
    // it at server start, so permissionMode is not set by the build.
    expect(cfg.interactions).toEqual({ mode: "allow-all" });
    expect(cfg.claude.permissionMode).not.toBe("bypassPermissions");
    expect(cfg.claude.settingSources).toEqual(["project"]);
    expect(cfg.claude.model).toBe("claude-opus-5");
    expect(cfg.claude.effort).toBe("medium");
    expect(cfg.claude.thinking).toEqual({ type: "adaptive" });
    expect(cfg.claude.systemPromptAppend).toMatch(/working on/);
    expect(cfg.claude.enabledPlugins).toEqual({ "superpowers@superpowers-marketplace": true });
    // The fixture's marketplace and ref both land here (the id is explicit, so
    // only this map observes them): dropping either from the manifest changes it.
    expect(cfg.claude.marketplaces).toEqual(MARKETPLACES);
    expect(cfg.claude.additionalDirectories).toEqual([ATTACHMENTS]);

    // The v2 shape is not deprecated: nothing to warn about.
    expect(warn).not.toHaveBeenCalled();
  });

  it("v2 codex: validates and yields allow-all, the prompt, effort, live web search, the attachments dir and the fixed settings", () => {
    const { cfg, manifest } = build(fixture("manifest-v2-codex.json"));
    expectSharedContract(manifest, cfg);

    expect(cfg.interactions).toEqual({ mode: "allow-all" });
    // Every value below differs from a2a-codex's default (model "auto",
    // webSearchMode "disabled", skipGitRepoCheck false, no extra directories,
    // ttl one hour), so each assertion fails if its mapping is dropped.
    expect(cfg.codex.model).toBe("gpt-5.5");
    expect(cfg.codex.configOverrides.model_reasoning_effort).toBe("medium");
    expect(cfg.codex.developerInstructions).toMatch(/working on/);
    expect(cfg.codex.webSearchMode).toBe("live");
    expect(cfg.codex.additionalDirectories).toEqual([ATTACHMENTS]);
    expect(cfg.codex.skipGitRepoCheck).toBe(true);
    expect(cfg.codex.workingDirectory).toBe(WORKDIR);
    expect(cfg.session.ttl).toBe(2_592_000_000);
    expect(cfg.timeouts.prompt).toBe(0);
  });

  it("v1 claude (today's throngx shape): still validates and yields interactions allow-all with permissionMode bypassPermissions", () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    const { cfg, manifest } = build(fixture("manifest-v1-claude.json"));
    expectSharedContract(manifest, cfg);

    expect(cfg.interactions).toEqual({ mode: "allow-all" });
    expect(cfg.claude.permissionMode).toBe("bypassPermissions");
    expect(cfg.claude.dangerouslyAllowBypassPermissions).toBe(true);
    expect(cfg.claude.model).toBe("claude-opus-5");
    expect(cfg.claude.effort).toBe("medium");
    expect(cfg.claude.thinking).toEqual({ type: "adaptive" });
    expect(cfg.claude.systemPromptAppend).toMatch(/working on/);
    expect(cfg.claude.enabledPlugins).toEqual({ "superpowers@superpowers-marketplace": true });
    expect(cfg.claude.marketplaces).toEqual(MARKETPLACES);
    expect(cfg.claude.additionalDirectories).toEqual([ATTACHMENTS]);

    // One deprecation line for the validation, naming the keys and nothing else.
    const deprecations = warn.mock.calls.filter(([msg]) => /deprecated flat claude shape/.test(msg));
    expect(deprecations).toHaveLength(1);
    const ctx = deprecations[0][1] as { keys: string[] };
    expect([...ctx.keys].sort()).toEqual(
      ["effort", "model", "permission_mode", "plugins", "system_prompt_append", "thinking"].sort(),
    );
    expect(JSON.stringify(deprecations[0])).not.toMatch(/working on|REDACTED/);
  });

  it("v1 shape with platform codex is rejected on agent.codex and the flat keys", () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    const input = fixture("manifest-v1-claude.json");
    input.agent.platform = "codex";
    input.agent.auth = { type: "api_key", token: "REDACTED" };

    const fields = errorFields(input);
    expect(fields).toContain("agent.codex");
    expect(fields).toContain("agent.system_prompt_append");
    expect(fields).toContain("agent.model");
    // Codex has no legacy mode, so nothing is deprecated, only refused.
    expect(warn).not.toHaveBeenCalled();
  });

  // The value assertions above observe every top-level key whose value means
  // something on this side; `env` and `secrets` are legitimately empty in a
  // typical task, and validate() defaults a missing one to {}, so only their
  // presence can be pinned. This pins it, for every key at once.
  it.each(["manifest-v2-claude.json", "manifest-v2-codex.json", "manifest-v1-claude.json"])(
    "%s carries exactly the top-level keys the control plane sends",
    (name) => {
      expect(Object.keys(fixture(name)).sort()).toEqual([...MANIFEST_KEYS].sort());
    },
  );

  it("a claude section sent to codex is rejected on agent.claude", () => {
    const input = fixture("manifest-v2-codex.json");
    input.agent.claude = fixture("manifest-v2-claude.json").agent.claude;

    expect(errorFields(input)).toContain("agent.claude");
  });
});
