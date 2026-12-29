import { describe, expect, it } from "vitest";
import type { Manifest } from "@throng/agent-core";
import { buildAgentConfig } from "./build.js";
import { EMPTY_PLUGINS, resolvePlugins, type ResolvedPlugins } from "./plugins.js";
import type { ResolvedClaudeAgent } from "../manifest/claude-agent.js";

const manifest = (
  keys: Record<string, unknown>,
  plugins: ResolvedPlugins = EMPTY_PLUGINS,
  over: Partial<Manifest<ResolvedClaudeAgent>> = {},
): Manifest<ResolvedClaudeAgent> => ({
  repos: [{ url: "https://x/y", ref: "main", dest: "app", primary: true, token: null }],
  github_token: null,
  user_identity: { name: null, email: null },
  mcp_servers: {},
  setup_commands: [],
  platform: "claude",
  agent: { keys, plugins, auth: null, interactions: undefined, legacy: false },
  ...over,
});

/** Resolves a manifest `agent.plugins` list, failing the test if invalid. */
function resolved(entries: unknown[]): ResolvedPlugins {
  const r = resolvePlugins(entries);
  if (!r.ok) throw new Error(`fixture did not resolve: ${JSON.stringify(r.errors)}`);
  return r.resolved;
}

describe("buildAgentConfig", () => {
  it("sets name, project-only settingSources, and workingDirectory", () => {
    const cfg = buildAgentConfig(manifest({}), "/work/app");
    expect(cfg.agentCard.name).toBe("Throng Agent A2A Claude");
    expect(cfg.claude.workingDirectory).toBe("/work/app");
    // "project" loads the repo's CLAUDE.md; "user"/"local" stay excluded.
    expect(cfg.claude.settingSources).toEqual(["project"]);
    expect(cfg.claude.permissionMode).toBe("acceptEdits");
  });

  // A2A v1.0 rejects a card with an empty skills array.
  it("declares a software-development skill on the agent card", () => {
    const cfg = buildAgentConfig(manifest({}), "/work/app");
    expect(cfg.agentCard.skills).toHaveLength(1);
    const [skill] = cfg.agentCard.skills!;
    expect(skill.id).toBe("software-development");
    expect(skill.name).toBeTruthy();
    expect(skill.description).toBeTruthy();
    expect(skill.tags!.length).toBeGreaterThan(0);
  });

  // Throng agent turns routinely run past the wrapper's ten-minute default, and
  // a truncated turn is worse than a slow one. 0 disables the bound outright.
  it("disables the wrapper's prompt timeout", () => {
    const cfg = buildAgentConfig(manifest({}), "/work/app");
    expect(cfg.timeouts.prompt).toBe(0);
  });

  // Throng switches a session's model mid-conversation by sending per-turn run
  // options; the wrapper ignores them unless the feature is on.
  it("enables per-turn run options with no model allow-list", () => {
    const cfg = buildAgentConfig(manifest({}), "/work/app");
    expect(cfg.features.runOptions).toBe(true);
    expect(cfg.features.runOptionsAllowedModels ?? []).toEqual([]);
    // Deep-merged, so the wrapper's other feature defaults survive.
    expect(cfg.features.emitThinkingEvents).toBe(true);
  });

  // The wrapper defaults marketplaces/enabledPlugins to {}, and omits the SDK
  // settings tier entirely while they are empty — so "no plugins" is {}, not unset.
  it("leaves the plugin channel empty when no plugins are configured", () => {
    const cfg = buildAgentConfig(manifest({}), "/work/app");
    expect(cfg.claude.marketplaces).toEqual({});
    expect(cfg.claude.enabledPlugins).toEqual({});
  });

  it("routes marketplace plugins to the settings-backed channel", () => {
    const plugins = resolved([
      { name: "superpowers", marketplace: "obra/superpowers-marketplace", ref: "v1.0.12" },
    ]);
    const cfg = buildAgentConfig(manifest({}, plugins), "/work/app");
    expect(cfg.claude.marketplaces).toEqual({
      "superpowers-marketplace": {
        source: { source: "github", repo: "obra/superpowers-marketplace", ref: "v1.0.12" },
      },
    });
    expect(cfg.claude.enabledPlugins).toEqual({ "superpowers@superpowers-marketplace": true });
  });

  it("carries several marketplaces at once", () => {
    const plugins = resolved([
      { name: "sp", marketplace: "obra/superpowers-marketplace", ref: "v1.0.12" },
      { name: "hs", marketplace: "acme/house-style", ref: "v2" },
    ]);
    const cfg = buildAgentConfig(manifest({}, plugins), "/work/app");
    expect(Object.keys(cfg.claude.marketplaces!).sort()).toEqual(["house-style", "superpowers-marketplace"]);
    expect(cfg.claude.enabledPlugins).toEqual({
      "sp@superpowers-marketplace": true,
      "hs@house-style": true,
    });
  });

  it("overlays known agent keys onto claude config", () => {
    const cfg = buildAgentConfig(
      manifest({
        model: "claude-sonnet-5",
        permission_mode: "plan",
        system_prompt_append: "Be terse.",
        allowed_tools: ["Read", "Bash"],
        max_turns: 12,
      }),
      "/work/app",
    );
    expect(cfg.claude.model).toBe("claude-sonnet-5");
    expect(cfg.claude.permissionMode).toBe("plan");
    expect(cfg.claude.systemPromptAppend).toBe("Be terse.");
    expect(cfg.claude.allowedTools).toEqual(["Read", "Bash"]);
    expect(cfg.claude.maxTurns).toBe(12);
  });

  it("sets dangerouslyAllowBypassPermissions when permission_mode is bypassPermissions", () => {
    const cfg = buildAgentConfig(manifest({ permission_mode: "bypassPermissions" }), "/work/app");
    expect(cfg.claude.permissionMode).toBe("bypassPermissions");
    expect(cfg.claude.dangerouslyAllowBypassPermissions).toBe(true);
  });

  it("does not set dangerouslyAllowBypassPermissions for non-bypass modes", () => {
    const cfg = buildAgentConfig(manifest({ permission_mode: "plan" }), "/work/app");
    expect(cfg.claude.dangerouslyAllowBypassPermissions).toBeFalsy();
  });

  it("ignores unknown agent keys", () => {
    const cfg = buildAgentConfig(manifest({ nonsense: true }), "/work/app");
    expect(cfg.claude.workingDirectory).toBe("/work/app");
  });

  it("pins server bind to 0.0.0.0 regardless of container HOSTNAME/PORT env", () => {
    const prevHost = process.env.HOSTNAME;
    const prevPort = process.env.PORT;
    process.env.HOSTNAME = "container-abc123";
    process.env.PORT = "9999";
    try {
      const cfg = buildAgentConfig(manifest({}), "/work/app");
      expect(cfg.server.hostname).toBe("0.0.0.0");
      expect(cfg.server.port).toBe(3030);
    } finally {
      if (prevHost === undefined) delete process.env.HOSTNAME;
      else process.env.HOSTNAME = prevHost;
      if (prevPort === undefined) delete process.env.PORT;
      else process.env.PORT = prevPort;
    }
  });

  // Core 3.3.0 refuses a loopback request whose Host it does not know. E2B
  // forwards into the sandbox with a hostname the process never learns, so the
  // guard is switched off; the sandbox is the trust boundary and the server
  // already binds every interface.
  it("disables the wrapper's loopback Host guard", () => {
    const cfg = buildAgentConfig(manifest({}), "/work/app");
    expect(cfg.server.allowedHosts).toEqual(["*"]);
    expect(cfg.server.hostname).toBe("0.0.0.0");
  });

  it("advertises https by default and http when ADVERTISE_PROTOCOL is set", () => {
    const prev = process.env.ADVERTISE_PROTOCOL;
    try {
      delete process.env.ADVERTISE_PROTOCOL;
      expect(buildAgentConfig(manifest({}), "/work/app").server.advertiseProtocol).toBe("https");

      process.env.ADVERTISE_PROTOCOL = "http";
      expect(buildAgentConfig(manifest({}), "/work/app").server.advertiseProtocol).toBe("http");
    } finally {
      if (prev === undefined) delete process.env.ADVERTISE_PROTOCOL;
      else process.env.ADVERTISE_PROTOCOL = prev;
    }
  });

  it("maps the model name onto claude.model as a plain string", () => {
    const cfg = buildAgentConfig(manifest({ model: "claude-opus-4-8" }), "/work/app");
    expect(cfg.claude.model).toBe("claude-opus-4-8");
  });

  it("maps effort onto claude.effort", () => {
    const cfg = buildAgentConfig(manifest({ model: "claude-opus-4-8", effort: "xhigh" }), "/work/app");
    expect(cfg.claude.effort).toBe("xhigh");
  });

  it("maps adaptive thinking onto claude.thinking", () => {
    const cfg = buildAgentConfig(
      manifest({ model: "claude-opus-4-8", thinking: { type: "adaptive" } }),
      "/work/app",
    );
    expect(cfg.claude.thinking).toEqual({ type: "adaptive" });
  });

  it("renames budget_tokens to budgetTokens for enabled thinking", () => {
    const cfg = buildAgentConfig(
      manifest({ thinking: { type: "enabled", budget_tokens: 8000 } }),
      "/work/app",
    );
    expect(cfg.claude.thinking).toEqual({ type: "enabled", budgetTokens: 8000 });
  });

  it("sets thinking and effort even without a model name", () => {
    const cfg = buildAgentConfig(
      manifest({ thinking: { type: "disabled" }, effort: "low" }),
      "/work/app",
    );
    expect(cfg.claude.model).toBeUndefined();
    expect(cfg.claude.thinking).toEqual({ type: "disabled" });
    expect(cfg.claude.effort).toBe("low");
  });

  // The wrapper only fills in thinking.display — leaving `display` unset here is
  // what lets it do that, and is why thinking sideband events carry any text.
  it("leaves thinking.display to the wrapper", () => {
    const cfg = buildAgentConfig(manifest({ thinking: { type: "adaptive" } }), "/work/app");
    expect(cfg.claude.thinking).not.toHaveProperty("display");
  });

  it("maps output_format onto the wrapper's outputFormat", () => {
    const outputFormat = {
      type: "json_schema",
      schema: { type: "object", properties: { status: { type: "string" } } },
    };
    const cfg = buildAgentConfig(manifest({ output_format: outputFormat }), "/work/app");
    expect(cfg.claude.outputFormat).toEqual(outputFormat);
  });

  // Only the outer key is renamed. The schema body carries JSON Schema's own
  // vocabulary (additionalProperties, required, …) and must survive untouched.
  it("passes the schema body through without rewriting its keys", () => {
    const schema = {
      type: "object",
      properties: {
        status: { type: "string", enum: ["completed", "blocked"] },
        documents_created: { type: "array", items: { type: "string" } },
      },
      required: ["status"],
      additionalProperties: false,
    };
    const cfg = buildAgentConfig(
      manifest({ output_format: { type: "json_schema", schema } }),
      "/work/app",
    );
    expect(cfg.claude.outputFormat?.schema).toEqual(schema);
  });

  // Absent means "wrapper default" — freeform text — not an empty format object.
  it("leaves outputFormat unset when the manifest omits it", () => {
    const cfg = buildAgentConfig(manifest({}), "/work/app");
    expect(cfg.claude.outputFormat).toBeUndefined();
  });

  it("sets additionalDirectories when attachment dirs are provided", () => {
    const cfg = buildAgentConfig(manifest({}), "/work/app", ["/work/attachments"]);
    expect(cfg.claude.additionalDirectories).toEqual(["/work/attachments"]);
  });

  it("leaves additionalDirectories unset when none are provided", () => {
    const cfg = buildAgentConfig(manifest({}), "/work/app");
    expect(cfg.claude.additionalDirectories ?? []).toEqual([]);
  });
});

describe("mcp servers", () => {
  it("passes the manifest's mcp_servers to AgentConfig.mcp", () => {
    const m = manifest({}, EMPTY_PLUGINS, {
      mcp_servers: {
        throng: {
          type: "http",
          url: "https://throng.example/orgs/x/mcp",
          headers: { Authorization: "Bearer t" },
        },
      },
    });

    const config = buildAgentConfig(m, "/workspace/app");

    // `mcp` is a sibling of `claude` on AgentConfig, not a field inside it.
    expect(config.mcp?.throng).toEqual({
      type: "http",
      url: "https://throng.example/orgs/x/mcp",
      headers: { Authorization: "Bearer t" },
    });
  });

  it("leaves mcp unset when the manifest carries none", () => {
    const config = buildAgentConfig(manifest({}, EMPTY_PLUGINS, { mcp_servers: {} }), "/workspace/app");

    expect(config.mcp ?? {}).toEqual({});
  });
});

describe("interactions", () => {
  it("passes interactions through verbatim", () => {
    const m = manifest({}, EMPTY_PLUGINS, {
      agent: {
        keys: {},
        plugins: EMPTY_PLUGINS,
        auth: null,
        interactions: { mode: "allow-all" },
        legacy: false,
      },
    });

    // Verbatim: a2a-claude's applyAllowAll is what turns the mode into
    // permission settings, at server creation.
    expect(buildAgentConfig(m, "/workspace/app").interactions).toEqual({ mode: "allow-all" });
  });

  it("leaves interactions unset when the manifest carries none", () => {
    expect(buildAgentConfig(manifest({}), "/workspace/app").interactions).toBeUndefined();
  });
});
