import { describe, expect, it } from "vitest";
import type { InteractionsConfig, Manifest } from "@throng/agent-core";
import { buildAgentConfig, CODEX_SESSION_TTL_MS } from "./build.js";
import type { CodexSection, ResolvedCodexAgent } from "../manifest/codex-agent.js";

const manifest = (
  section: CodexSection,
  interactions: InteractionsConfig | undefined = undefined,
  over: Partial<Manifest<ResolvedCodexAgent>> = {},
): Manifest<ResolvedCodexAgent> => ({
  repos: [{ url: "https://x/y", ref: "main", dest: "app", primary: true, token: null }],
  github_token: null,
  user_identity: { name: null, email: null },
  mcp_servers: {},
  setup_commands: [],
  platform: "codex",
  agent: { section, auth: null, interactions },
  ...over,
});

describe("buildAgentConfig", () => {
  it("sets the agent card name and codex working directory", () => {
    const cfg = buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/work/app");
    expect(cfg.agentCard.name).toBe("Throng Agent A2A Codex");
    expect(cfg.codex.workingDirectory).toBe("/work/app");
  });

  // A2A v1.0 rejects a card with an empty skills array.
  it("declares a software-development skill on the agent card", () => {
    const cfg = buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/work/app");
    expect(cfg.agentCard.skills).toHaveLength(1);
    const [skill] = cfg.agentCard.skills!;
    expect(skill.id).toBe("software-development");
    expect(skill.name).toBeTruthy();
    expect(skill.description).toBeTruthy();
    expect(skill.tags!.length).toBeGreaterThan(0);
  });

  it("maps the section onto the codex block", () => {
    const cfg = buildAgentConfig(
      manifest({
        model: "gpt-5-codex",
        model_reasoning_effort: "high",
        developer_instructions: "Be careful.",
        web_search_mode: "live",
        sandbox_mode: "danger-full-access",
        // "on-failure" is the only policy distinguishable from the wrapper's
        // default, so it is what shows the key reaching codex.approvalPolicy
        // rather than being defaulted there. What it reaches is all this pins:
        // a2a-codex coerces "on-failure" back to "never" on every turn, and
        // applyAllowAll overwrites it outright, so the value changes nothing
        // about the run (docs/manifest.md, "neither value changes anything").
        approval_policy: "on-failure",
        network_access_enabled: true,
      }),
      "/work/app",
    );
    expect(cfg.codex.model).toBe("gpt-5-codex");
    // Codex exposes reasoning effort only as a config override, never as an
    // SDK field, so this is the one key the adapter synthesises.
    expect(cfg.codex.configOverrides).toEqual({ model_reasoning_effort: "high" });
    expect(cfg.codex.developerInstructions).toBe("Be careful.");
    expect(cfg.codex.webSearchMode).toBe("live");
    expect(cfg.codex.sandboxMode).toBe("danger-full-access");
    expect(cfg.codex.approvalPolicy).toBe("on-failure");
    expect(cfg.codex.networkAccessEnabled).toBe(true);
  });

  it("leaves configOverrides unset when no effort was sent", () => {
    const cfg = buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/work/app");
    expect(cfg.codex.configOverrides).toBeUndefined();
  });

  // Everything the manifest did not set stays at the wrapper's own default.
  it("leaves the optional codex knobs to the wrapper's defaults when absent", () => {
    const cfg = buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/work/app");
    expect(cfg.codex.developerInstructions).toBeUndefined();
    expect(cfg.codex.webSearchMode).toBe("disabled");
    expect(cfg.codex.sandboxMode).toBe("workspace-write");
    expect(cfg.codex.approvalPolicy).toBe("never");
    expect(cfg.codex.networkAccessEnabled).toBe(false);
  });

  it("fixes skipGitRepoCheck, a 30-day session ttl and a disabled prompt timeout", () => {
    const cfg = buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/work/app");
    expect(cfg.codex.skipGitRepoCheck).toBe(true);
    expect(CODEX_SESSION_TTL_MS).toBe(2_592_000_000); // 30 days, in ms
    expect(cfg.session.ttl).toBe(CODEX_SESSION_TTL_MS);
    expect(cfg.timeouts.prompt).toBe(0);
  });

  it("pins server bind to 0.0.0.0 regardless of container HOSTNAME/PORT env", () => {
    const prevHost = process.env.HOSTNAME;
    const prevPort = process.env.PORT;
    process.env.HOSTNAME = "container-abc123";
    process.env.PORT = "9999";
    try {
      const cfg = buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/work/app");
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
    const cfg = buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/work/app");
    expect(cfg.server.allowedHosts).toEqual(["*"]);
    expect(cfg.server.hostname).toBe("0.0.0.0");
  });

  it("advertises https by default and http when ADVERTISE_PROTOCOL is set", () => {
    const prev = process.env.ADVERTISE_PROTOCOL;
    try {
      delete process.env.ADVERTISE_PROTOCOL;
      expect(
        buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/work/app").server.advertiseProtocol,
      ).toBe("https");

      process.env.ADVERTISE_PROTOCOL = "http";
      expect(
        buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/work/app").server.advertiseProtocol,
      ).toBe("http");
    } finally {
      if (prev === undefined) delete process.env.ADVERTISE_PROTOCOL;
      else process.env.ADVERTISE_PROTOCOL = prev;
    }
  });
});

describe("additional directories", () => {
  // Core passes the attachments dir, and the manifest may name it too — Codex
  // would otherwise be granted the same path twice.
  it("merges core's additional directories after the manifest's and deduplicates", () => {
    const cfg = buildAgentConfig(
      manifest({ model: "gpt-5-codex", additional_directories: ["/w/attachments", "/opt/x"] }),
      "/work/app",
      ["/w/attachments", "/opt/core"],
    );

    expect(cfg.codex.additionalDirectories).toEqual(["/w/attachments", "/opt/x", "/opt/core"]);
  });

  it("attaches core's directories when the manifest names none", () => {
    const cfg = buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/work/app", [
      "/w/attachments",
    ]);

    expect(cfg.codex.additionalDirectories).toEqual(["/w/attachments"]);
  });

  // [] is the wrapper's own default, which resolveConfig fills in: the adapter
  // adding nothing and the adapter adding an empty list are the same config.
  it("falls through to the wrapper's default when the manifest and core name no directories", () => {
    const cfg = buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/work/app");

    expect(cfg.codex.additionalDirectories).toEqual([]);
  });
});

describe("interactions", () => {
  it("passes interactions through verbatim", () => {
    const cfg = buildAgentConfig(
      manifest({ model: "gpt-5-codex" }, { mode: "allow-all" }),
      "/workspace/app",
    );

    // Verbatim: a2a-codex's applyAllowAll is what turns the mode into the
    // sandbox, approval and network settings, at server creation.
    expect(cfg.interactions).toEqual({ mode: "allow-all" });
  });

  it("leaves interactions unset when the manifest carries none", () => {
    const cfg = buildAgentConfig(manifest({ model: "gpt-5-codex" }), "/workspace/app");

    expect(cfg.interactions).toBeUndefined();
  });
});

describe("mcp servers", () => {
  it("passes the manifest's mcp_servers to AgentConfig.mcp", () => {
    const m = manifest({ model: "gpt-5-codex" }, undefined, {
      mcp_servers: {
        throng: {
          type: "http",
          url: "https://throng.example/orgs/x/mcp",
          headers: { Authorization: "Bearer t" },
        },
      },
    });

    const config = buildAgentConfig(m, "/workspace/app");

    // `mcp` is a sibling of `codex` on AgentConfig, not a field inside it.
    expect(config.mcp?.throng).toEqual({
      type: "http",
      url: "https://throng.example/orgs/x/mcp",
      headers: { Authorization: "Bearer t" },
    });
  });

  it("leaves mcp unset when the manifest carries none", () => {
    const config = buildAgentConfig(
      manifest({ model: "gpt-5-codex" }, undefined, { mcp_servers: {} }),
      "/workspace/app",
    );

    expect(config.mcp ?? {}).toEqual({});
  });
});
