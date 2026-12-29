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
const ATTACHMENTS = "/home/user/workspace/attachments";
// What the fixtures' single plugin entry resolves to: id from marketplace_id,
// repo from marketplace, ref from ref.
const MARKETPLACES = {
  "superpowers-marketplace": {
    source: { source: "github", repo: "obra/superpowers-marketplace", ref: "main" },
  },
};

// validate() + the adapter's own buildAgentConfig, the pair boot runs. The
// config comes back loosely typed: each engine's AgentConfig is its own type.
function build(input: unknown): Record<string, any> {
  const r = validate(input, createRegistry());
  if (!r.ok) throw new Error(`fixture did not validate: ${JSON.stringify(r.errors)}`);
  return r.adapter.buildAgentConfig(r.manifest, WORKDIR, [ATTACHMENTS]) as Record<string, any>;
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
    const cfg = build(fixture("manifest-v2-claude.json"));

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
    expect(cfg.mcp.throng.url).toMatch(/\/mcp$/);

    // The v2 shape is not deprecated: nothing to warn about.
    expect(warn).not.toHaveBeenCalled();
  });

  it("v2 codex: validates and yields allow-all, the prompt, effort, live web search, the attachments dir and the fixed settings", () => {
    const cfg = build(fixture("manifest-v2-codex.json"));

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
    expect(cfg.mcp.throng.url).toMatch(/\/mcp$/);
  });

  it("v1 claude (today's throngx shape): still validates and yields interactions allow-all with permissionMode bypassPermissions", () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    const cfg = build(fixture("manifest-v1-claude.json"));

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

  it("a claude section sent to codex is rejected on agent.claude", () => {
    const input = fixture("manifest-v2-codex.json");
    input.agent.claude = fixture("manifest-v2-claude.json").agent.claude;

    expect(errorFields(input)).toContain("agent.claude");
  });
});
