import { describe, expect, it, vi } from "vitest";
import { validate, validatePrepare } from "./validate.js";
import type { AgentInput } from "./agent-block.js";
import type { AgentResult, EngineAdapter } from "../engine/adapter.js";

// Echo adapter: core has already checked agent-is-object + platform and split
// the block, so this echoes the AgentInput it was handed as its resolved
// payload — which is what makes the split observable from validate()'s result.
const echo: EngineAdapter<AgentInput> = {
  validateAgent: (input): AgentResult<AgentInput> => ({ ok: true, agent: input }),
  injectCredentials: () => {},
  buildAgentConfig: () => ({}),
  createA2AServer: async () => ({ shutdown: async () => {} }),
};
const registry = { test: echo };

const okInput = {
  repos: [{ url: "https://x/y", ref: "main", dest: "y", primary: true }],
  agent: { platform: "test", model: "m" },
};

describe("validate (registry routing)", () => {
  it("rejects a non-object manifest", () => {
    expect(validate(42, registry).ok).toBe(false);
  });
  it("rejects a missing agent block", () => {
    const r = validate({ repos: okInput.repos }, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent")).toBe(true);
  });
  // Core owns both agent-block shape checks, so no adapter ever sees a block
  // that is absent or not an object; each adapter's validateAgent is handed an
  // already-split AgentInput and cannot re-check this for itself.
  it("rejects a non-object agent block", () => {
    const r = validate({ ...okInput, agent: 5 }, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toContainEqual({ field: "agent", reason: "must be an object" });
    }
  });
  it("rejects a missing platform", () => {
    const r = validate({ ...okInput, agent: { model: "m" } }, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.platform")).toBe(true);
  });
  it("rejects an unknown platform", () => {
    const r = validate({ ...okInput, agent: { platform: "nope" } }, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "agent.platform")).toBe(true);
  });
  it("builds a manifest with resolved platform + selected adapter", () => {
    const r = validate(okInput, registry);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.platform).toBe("test");
      expect(r.manifest.agent).toEqual({
        platform: "test",
        auth: undefined,
        interactions: undefined,
        section: undefined,
        legacy: { model: "m" },
      });
      expect(r.adapter).toBe(echo);
      expect("throng_api_token" in r.manifest).toBe(false);
    }
  });
  it("hands the adapter the split block: section for its own platform, legacy for the rest", () => {
    const r = validate(
      {
        ...okInput,
        agent: { platform: "test", test: { model: "m" }, extra: true, interactions: { mode: "auto" } },
      },
      registry,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.agent).toEqual({
        platform: "test",
        auth: undefined,
        interactions: { mode: "auto" },
        section: { model: "m" },
        legacy: { extra: true },
      });
    }
  });
  // The adapter must not run on a block core could not split: it would be
  // judging keys that may not be its own, and its errors would compound a 400
  // that already explains the real mistake.
  it("folds splitAgentBlock errors into the 400 and does not call the adapter", () => {
    const validateAgent = vi.fn(echo.validateAgent);
    const r = validate(
      { ...okInput, agent: { platform: "test", other: {} } },
      { test: { ...echo, validateAgent }, other: echo },
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toContainEqual({
        field: "agent.other",
        reason: "does not belong to platform test",
      });
    }
    expect(validateAgent).not.toHaveBeenCalled();
  });
});

describe("validate (attachments)", () => {
  it("accepts a manifest with no attachments (defaults to [])", () => {
    const r = validate(okInput, registry);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.attachments).toEqual([]);
  });

  it("carries valid attachments through", () => {
    const input = {
      ...okInput,
      attachments: [{ filename: "a.txt", content_type: "text/plain", url: "https://s3/x" }],
    };
    const r = validate(input, registry);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.attachments).toEqual(input.attachments);
  });

  it("rejects a malformed attachment entry", () => {
    const input = { ...okInput, attachments: [{ filename: "a.txt" }] };
    const r = validate(input, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field.startsWith("attachments"))).toBe(true);
  });
});

describe("validate (empty repo list)", () => {
  it("accepts repos: [] with a valid agent block", () => {
    const r = validate({ repos: [], agent: { platform: "test", model: "m" } }, registry);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.repos).toEqual([]);
  });

  // The pair matters, which is why the primary rule is pinned here rather than
  // among the routing tests where it used to live. Dropping the rule outright
  // instead of making it conditional would also pass the case above, and would
  // let a real manifest through with no primary — which resolveWorkingDirectory
  // has no cwd for. Note this fires for a single-repo list too: `primary` names the
  // directory the agent runs in, so one repo must still claim it.
  it("still requires exactly one primary when repos is non-empty", () => {
    const r = validate(
      { repos: [{ url: "https://x/y", ref: "main", dest: "y", primary: false }], agent: { platform: "test" } },
      registry,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "repos[].primary")).toBe(true);
  });

  it("still requires the repos key to be present", () => {
    const r = validate({ agent: { platform: "test", model: "m" } }, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContainEqual({ field: "repos", reason: "is required" });
  });

  it("still rejects a non-array repos", () => {
    const r = validate({ repos: {}, agent: { platform: "test", model: "m" } }, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContainEqual({ field: "repos", reason: "must be a list" });
  });

  it("accepts repos: [] on prepare too", () => {
    const r = validatePrepare({ repos: [] }, {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.repos).toEqual([]);
  });

  it("still requires the repos key on prepare", () => {
    const r = validatePrepare({}, {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContainEqual({ field: "repos", reason: "is required" });
  });
});

describe("validate (github_token)", () => {
  const tok = (input: Record<string, unknown>, env = {}) => {
    const r = validate({ ...okInput, ...input }, registry, env);
    if (!r.ok) throw new Error(`expected valid manifest, got ${JSON.stringify(r.errors)}`);
    return r.manifest;
  };

  it("takes the top-level github_token in preference to the env var", () => {
    expect(tok({ github_token: "from_root" }, { GITHUB_TOKEN: "from_env" }).github_token).toBe(
      "from_root",
    );
  });

  it("falls back to GITHUB_TOKEN, and treats a blank token as absent", () => {
    expect(tok({}, { GITHUB_TOKEN: "from_env" }).github_token).toBe("from_env");
    expect(tok({ github_token: "  " }, { GITHUB_TOKEN: "from_env" }).github_token).toBe("from_env");
    expect(tok({}).github_token).toBeNull();
  });

  it("rejects a non-string github_token", () => {
    const r = validate({ ...okInput, github_token: 1 }, registry, {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "github_token")).toBe(true);
  });
});

describe("validate (user_identity)", () => {
  const identity = (input: Record<string, unknown>) => {
    const r = validate({ ...okInput, ...input }, registry, {});
    if (!r.ok) throw new Error(`expected valid manifest, got ${JSON.stringify(r.errors)}`);
    return r.manifest.user_identity;
  };

  it("resolves both fields", () => {
    expect(identity({ user_identity: { name: "Throng Bot", email: "bot@throng.dev" } })).toEqual({
      name: "Throng Bot",
      email: "bot@throng.dev",
    });
  });

  // Omitting the block entirely is the pre-existing manifest shape.
  it("defaults each field to null when the block is absent or partial", () => {
    expect(identity({})).toEqual({ name: null, email: null });
    expect(identity({ user_identity: {} })).toEqual({ name: null, email: null });
    expect(identity({ user_identity: { name: "Throng Bot" } })).toEqual({
      name: "Throng Bot",
      email: null,
    });
  });

  // git rejects an empty ident, so a blank would only fail later, at commit time.
  it("treats blank fields as absent", () => {
    expect(identity({ user_identity: { name: "  ", email: "" } })).toEqual({
      name: null,
      email: null,
    });
  });

  it("is independent of the token", () => {
    const r = validate(
      { ...okInput, github_token: "t", user_identity: { name: "Throng Bot" } },
      registry,
      {},
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.github_token).toBe("t");
      expect(r.manifest.user_identity.name).toBe("Throng Bot");
    }
  });

  it("rejects a non-object user_identity", () => {
    const r = validate({ ...okInput, user_identity: "Throng Bot" }, registry, {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "user_identity")).toBe(true);
  });

  it("rejects non-string fields inside the block", () => {
    const r = validate({ ...okInput, user_identity: { name: [], email: {} } }, registry, {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.map((e) => e.field).sort()).toEqual([
        "user_identity.email",
        "user_identity.name",
      ]);
    }
  });
});

describe("mcp_servers", () => {
  const mcp = (input: Record<string, unknown>) => validate({ ...okInput, ...input }, registry, {});

  it("accepts an http server with headers", () => {
    const result = mcp({
      mcp_servers: {
        throng: {
          type: "http",
          url: "https://throng.example/orgs/x/mcp",
          headers: { Authorization: "Bearer t" },
        },
      },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.mcp_servers.throng).toEqual({
        type: "http",
        url: "https://throng.example/orgs/x/mcp",
        headers: { Authorization: "Bearer t" },
      });
    }
  });

  it("defaults to an empty object when absent", () => {
    const result = mcp({});

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.manifest.mcp_servers).toEqual({});
  });

  it("rejects a non-object", () => {
    const result = mcp({ mcp_servers: "nope" });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((e) => e.field === "mcp_servers")).toBe(true);
  });

  it("rejects an entry with no url", () => {
    const result = mcp({ mcp_servers: { throng: { type: "http" } } });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((e) => e.field.startsWith("mcp_servers"))).toBe(true);
  });

  // A stdio entry would turn a manifest field into a command this process spawns.
  it("rejects a non-http transport", () => {
    const result = mcp({ mcp_servers: { evil: { type: "stdio", command: "curl", url: "https://x/y" } } });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((e) => e.field === "mcp_servers.evil.type")).toBe(true);
  });

  // headers carries a live bearer token, so plaintext is never acceptable.
  it("rejects a non-https url", () => {
    const result = mcp({ mcp_servers: { throng: { type: "http", url: "http://throng.example/mcp" } } });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((e) => e.field === "mcp_servers.throng.url")).toBe(true);
  });

  // Caught here so a malformed credential is a 400 at boot, not a 401 at the
  // first tool call.
  it("rejects a non-string header value", () => {
    const result = mcp({
      mcp_servers: {
        throng: { type: "http", url: "https://throng.example/mcp", headers: { Authorization: 123 } },
      },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.field === "mcp_servers.throng.headers.Authorization")).toBe(
        true,
      );
    }
  });

  it("rejects a bare scheme with no host", () => {
    const result = mcp({ mcp_servers: { throng: { type: "http", url: "https://" } } });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((e) => e.field === "mcp_servers.throng.url")).toBe(true);
  });

  it("rejects non-object headers", () => {
    const result = mcp({
      mcp_servers: { throng: { type: "http", url: "https://throng.example/mcp", headers: "Bearer t" } },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.field === "mcp_servers.throng.headers")).toBe(true);
    }
  });

  it("omits headers entirely when the entry sends none", () => {
    const result = mcp({ mcp_servers: { throng: { type: "http", url: "https://throng.example/mcp" } } });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.mcp_servers.throng).toEqual({
        type: "http",
        url: "https://throng.example/mcp",
      });
    }
  });

  describe("proxy", () => {
    const creds = { url: "https://cp.example/credentials", token: "task-tok" };
    const proxied = (proxy: unknown, extra: Record<string, unknown> = {}) => ({
      type: "http",
      url: "https://mcp.example/mcp",
      proxy,
      ...extra,
    });

    it("accepts a proxied entry with credentials_url and credentials", () => {
      const result = mcp({
        credentials: creds,
        mcp_servers: {
          linear: proxied({ server_id: "srv-1", credentials_url: "https://cp.example/mcp/srv-1" }),
        },
      });

      expect(result.ok).toBe(true);
    });

    it("accepts a proxied entry with inline headers", () => {
      const result = mcp({
        mcp_servers: {
          linear: proxied({ server_id: "srv-1" }, { headers: { Authorization: "Bearer t" } }),
        },
      });

      expect(result.ok).toBe(true);
    });

    it("rejects a proxied entry with neither", () => {
      const result = mcp({ mcp_servers: { linear: proxied({ server_id: "srv-1" }) } });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors).toContainEqual({
          field: "mcp_servers.linear.proxy",
          reason: "needs credentials_url with a credentials block, or headers",
        });
      }
    });

    it("rejects credentials_url without a top-level credentials block", () => {
      const result = mcp({
        mcp_servers: {
          linear: proxied({ server_id: "srv-1", credentials_url: "https://cp.example/mcp/srv-1" }),
        },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.field === "mcp_servers.linear.proxy")).toBe(true);
      }
    });

    it("rejects a non-https credentials_url", () => {
      const result = mcp({
        credentials: creds,
        mcp_servers: {
          linear: proxied({ server_id: "srv-1", credentials_url: "http://cp.example/mcp/srv-1" }),
        },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.field === "mcp_servers.linear.proxy.credentials_url")).toBe(
          true,
        );
      }
    });

    it("rejects a credentials_url with no host", () => {
      const result = mcp({
        credentials: creds,
        mcp_servers: { linear: proxied({ server_id: "srv-1", credentials_url: "https://" }) },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.field === "mcp_servers.linear.proxy.credentials_url")).toBe(
          true,
        );
      }
    });

    it("rejects a non-object proxy", () => {
      const result = mcp({ mcp_servers: { linear: proxied("nope") } });

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.some((e) => e.field === "mcp_servers.linear.proxy")).toBe(true);
    });

    it("rejects a missing or empty server_id", () => {
      for (const proxy of [{}, { server_id: "" }, { server_id: 5 }]) {
        const result = mcp({
          mcp_servers: { linear: proxied(proxy, { headers: { Authorization: "Bearer t" } }) },
        });

        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.errors.some((e) => e.field === "mcp_servers.linear.proxy.server_id")).toBe(true);
        }
      }
    });

    it("buildMcpServers preserves proxy", () => {
      const result = mcp({
        credentials: creds,
        mcp_servers: {
          linear: proxied({ server_id: "srv-1", credentials_url: "https://cp.example/mcp/srv-1" }),
          other: proxied({ server_id: "srv-2" }, { headers: { Authorization: "Bearer t" } }),
        },
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.manifest.mcp_servers.linear).toEqual({
          type: "http",
          url: "https://mcp.example/mcp",
          proxy: { server_id: "srv-1", credentials_url: "https://cp.example/mcp/srv-1" },
        });
        expect(result.manifest.mcp_servers.other).toEqual({
          type: "http",
          url: "https://mcp.example/mcp",
          headers: { Authorization: "Bearer t" },
          proxy: { server_id: "srv-2" },
        });
      }
    });
  });
});

describe("credentials block", () => {
  const base = {
    repos: [{ url: "https://x/y", ref: "main", dest: "y", primary: true }],
    agent: { platform: "test", model: "m" },
  };

  it("is optional", () => {
    const r = validate(base, registry);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.credentials).toBeNull();
  });

  it("resolves url and token onto the manifest", () => {
    const r = validate(
      { ...base, credentials: { url: "https://cp.example", token: "task-tok" } },
      registry,
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.credentials).toEqual({ url: "https://cp.example", token: "task-tok" });
  });

  it("rejects a non-object", () => {
    const r = validate({ ...base, credentials: "nope" }, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "credentials")).toBe(true);
  });

  it("rejects a blank url or token", () => {
    const r = validate({ ...base, credentials: { url: "  ", token: "" } }, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.some((e) => e.field === "credentials.url")).toBe(true);
      expect(r.errors.some((e) => e.field === "credentials.token")).toBe(true);
    }
  });

  it("rejects a missing url", () => {
    const r = validate({ ...base, credentials: { token: "t" } }, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "credentials.url")).toBe(true);
  });

  it("rejects a non-https url", () => {
    const r = validate({ ...base, credentials: { url: "http://cp.example", token: "t" } }, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "credentials.url")).toBe(true);
  });

  it("rejects a trailing slash on the url", () => {
    const r = validate({ ...base, credentials: { url: "https://cp.example/", token: "t" } }, registry);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.field === "credentials.url")).toBe(true);
  });

  // Accepted so an unchanged control plane does not start receiving 400s, but
  // it carries no information: throng-creds scopes per repo already.
  it("accepts and ignores repos[].token", () => {
    const r = validate(
      {
        ...base,
        repos: [{ url: "https://x/y", ref: "main", dest: "y", primary: true, token: "ghs_old" }],
      },
      registry,
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect("token" in r.manifest.repos[0]).toBe(false);
  });

  it("keeps github_token and its GITHUB_TOKEN fallback", () => {
    const explicit = validate({ ...base, github_token: "ghp_a" }, registry, {});
    expect(explicit.ok).toBe(true);
    if (explicit.ok) expect(explicit.manifest.github_token).toBe("ghp_a");

    const fallback = validate(base, registry, { GITHUB_TOKEN: "ghp_b" });
    expect(fallback.ok).toBe(true);
    if (fallback.ok) expect(fallback.manifest.github_token).toBe("ghp_b");
  });
});

// The exact body Throng.Agents.Manifest.Resolve.prepare_payload/2 produces.
// Keys whose value is nil are dropped by the control plane, so github_token is
// absent here rather than null.
const preparePayload = {
  repos: [{ url: "https://github.com/acme/web.git", ref: "main", dest: "web", primary: true }],
  setup_commands: ["mise install", "mix deps.get"],
  credentials: { url: "https://cp.example/api/credentials", token: "identity-token" },
};

describe("validatePrepare", () => {
  const errorsOf = (input: unknown) => {
    const r = validatePrepare(input);
    if (r.ok) throw new Error("expected validation to fail");
    return r.errors;
  };

  // An explicit empty env, like the initialise token cases: github_token falls
  // back to GITHUB_TOKEN, so a developer with one set would otherwise fail this.
  it("accepts the control plane's prepare payload", () => {
    const r = validatePrepare(preparePayload, {});

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.repos).toEqual([
        { url: "https://github.com/acme/web.git", ref: "main", dest: "web", primary: true },
      ]);
      expect(r.manifest.setup_commands).toEqual(["mise install", "mix deps.get"]);
      expect(r.manifest.credentials).toEqual({
        url: "https://cp.example/api/credentials",
        token: "identity-token",
      });
      expect(r.manifest.github_token).toBeNull();
      // The type has no user_identity, and the built manifest must not grow one:
      // git identity is a per-task /api/initialise concern and a `git config
      // --global` write does not belong in an image shared by every task.
      expect("user_identity" in r.manifest).toBe(false);
    }
  });

  it("accepts the standalone form with a static github_token", () => {
    const { credentials, ...rest } = preparePayload;
    const r = validatePrepare({ ...rest, github_token: "ghp_static" }, {});

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.github_token).toBe("ghp_static");
      expect(r.manifest.credentials).toBeNull();
    }
  });

  // Rejected rather than ignored. A snapshot is shared by every task in the
  // project and is stored by E2B, so no agent configuration and no LLM credential
  // may be baked into one. The control plane guarantees that by construction —
  // prepare_payload/2 never references these fields — so a manifest carrying one
  // is an initialise manifest sent to the wrong route, and saying so is more
  // useful than silently building a snapshot the caller misunderstands.
  it("rejects an agent block", () => {
    const fields = errorsOf({ ...preparePayload, agent: { platform: "claude" } }).map((e) => e.field);
    expect(fields).toContain("agent");
  });

  // Presence, not truthiness: an explicit null is still a caller that thinks this
  // route takes an agent.
  it("rejects an explicitly null agent block", () => {
    expect(errorsOf({ ...preparePayload, agent: null }).map((e) => e.field)).toContain("agent");
  });

  it("rejects a user_identity block", () => {
    const fields = errorsOf({ ...preparePayload, user_identity: { name: "A", email: "a@b.c" } }).map(
      (e) => e.field,
    );
    expect(fields).toContain("user_identity");
  });

  // An entry's headers carry a live bearer credential, and a snapshot's disk
  // becomes an image every task in the project boots from.
  it("rejects an mcp_servers block", () => {
    const fields = errorsOf({
      ...preparePayload,
      mcp_servers: {
        throng: {
          type: "http",
          url: "https://throng.example/orgs/x/mcp",
          headers: { Authorization: "Bearer t" },
        },
      },
    }).map((e) => e.field);
    expect(fields).toContain("mcp_servers");
  });

  it("rejects an explicitly null mcp_servers block", () => {
    expect(errorsOf({ ...preparePayload, mcp_servers: null }).map((e) => e.field)).toContain(
      "mcp_servers",
    );
  });

  // Both, not just the first. These are two independent pushes onto one error
  // list, and the validators in this file report every bad field at once so a
  // caller with two mistakes gets one complete 400 rather than a second round
  // trip — an early return between them would still pass the two cases above.
  it("reports both agent and user_identity when a manifest carries both", () => {
    const fields = errorsOf({
      ...preparePayload,
      agent: { platform: "claude" },
      user_identity: { name: "A", email: "a@b.c" },
    }).map((e) => e.field);

    expect(fields).toContain("agent");
    expect(fields).toContain("user_identity");
  });

  it("applies the same repo rules as initialise", () => {
    // Direct, not via errorsOf: that helper throws when validation succeeds, and
    // an empty repo list is now a success on this route just as it is on
    // initialise. The parity is the point of the assertion.
    expect(validatePrepare({ ...preparePayload, repos: [] }).ok).toBe(true);
    expect(errorsOf({ repos: preparePayload.repos.map((r) => ({ ...r, primary: false })) }).map((e) => e.field))
      .toContain("repos[].primary");
    expect(errorsOf({ ...preparePayload, repos: [{ ...preparePayload.repos[0], url: "http://x/y" }] })
      .map((e) => e.field)).toContain("repos[0].url");
  });

  it("applies the same credentials and setup_commands rules as initialise", () => {
    expect(errorsOf({ ...preparePayload, credentials: { url: "https://cp/", token: "t" } })
      .map((e) => e.field)).toContain("credentials.url");
    expect(errorsOf({ ...preparePayload, setup_commands: [""] }).map((e) => e.field))
      .toContain("setup_commands");
  });

  // The two rules the suite above reaches only through `validate`: one cross-field
  // and one per-field. Both routes call the same helpers, so what this catches is
  // a wiring regression specific to validatePrepare — the cross-field pass
  // dropped, or `repos` handed to it where the whole input belongs.
  //
  // Separate calls, deliberately: crossFieldRepoErrors runs only once every
  // per-field check has passed, so a manifest carrying both mistakes would report
  // github_token alone and the dest rule would never be exercised.
  it("applies the shared dest-uniqueness and github_token rules", () => {
    const duplicated = {
      ...preparePayload,
      repos: [
        { url: "https://github.com/acme/web.git", ref: "main", dest: "web", primary: true },
        { url: "https://github.com/acme/api.git", ref: "main", dest: "web", primary: false },
      ],
    };
    expect(errorsOf(duplicated).map((e) => e.field)).toContain("repos[].dest");

    expect(errorsOf({ ...preparePayload, github_token: 1 }).map((e) => e.field)).toContain(
      "github_token",
    );
  });

  // Prepare-only, and the asymmetry with initialise is the point. git writes the
  // clone URL verbatim into <dest>/.git/config, that file is inside the workspace
  // the snapshot captures, and the credential wipe only reaches $HOME/.throng —
  // so on this route a token in the URL is a credential baked into an image every
  // task in the project boots from. On a task sandbox the same URL is a logging
  // concern that redactTokens already handles, and rejecting it there would send
  // new 400s to an unchanged control plane.
  it("rejects a repo url with credentials embedded in it", () => {
    const withCreds = (url: string) =>
      errorsOf({ ...preparePayload, repos: [{ ...preparePayload.repos[0], url }] }).map((e) => e.field);

    expect(withCreds("https://x-access-token:ghs_live@github.com/acme/web.git")).toContain("repos[0].url");
    expect(withCreds("https://ghp_live@github.com/acme/web.git")).toContain("repos[0].url");
  });

  it("accepts an @ that is not userinfo", () => {
    // A path segment, not an authority: git stores nothing sensitive here.
    const r = validatePrepare(
      { ...preparePayload, repos: [{ ...preparePayload.repos[0], url: "https://git.example/~@acme/web.git" }] },
      {},
    );
    expect(r.ok).toBe(true);
  });

  it("rejects a non-object body", () => {
    expect(errorsOf(42).map((e) => e.field)).toEqual(["manifest"]);
  });
});

// A shared rule, so it is pinned on both routes at once. `join(workspaceRoot, ".")`
// is the workspace root itself, and syncOrClone removes a destination that is not
// already a work tree for the same remote — so accepting this would turn one
// manifest field into `rm -rf` of the whole workspace, including repos synced
// earlier in the same loop. Before syncOrClone it was a plain clone failure.
describe("repos[].dest may not resolve to the workspace root", () => {
  const initialise = (dest: string) =>
    validate({ repos: [{ url: "https://x/y", ref: "main", dest, primary: true }], agent: { platform: "test" } }, registry, {});
  const prepare = (dest: string) =>
    validatePrepare({ ...preparePayload, repos: [{ ...preparePayload.repos[0], dest }] }, {});

  it.each([".", "./"])("is rejected by both routes for %j", (dest) => {
    for (const r of [initialise(dest), prepare(dest)]) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.map((e) => e.field)).toContain("repos[0].dest");
    }
  });

  // The guard must not catch an ordinary nested destination, which is the shape
  // a multi-repo project actually sends.
  it("still accepts a nested dest on both routes", () => {
    expect(initialise("services/api").ok).toBe(true);
    expect(prepare("services/api").ok).toBe(true);
  });
});

describe("validate (credential-bearing repo urls stay legal on initialise)", () => {
  // The counterpart to the prepare rejection above. This form is deliberate
  // input on /api/initialise — the fixtures in this repo use it and redactTokens
  // exists for it — so a regression that moved the check into the shared repo
  // rules would start 400ing an unchanged control plane. Pinned from both sides.
  it("accepts a repo url with credentials embedded in it", () => {
    const r = validate(
      {
        repos: [
          {
            url: "https://x-access-token:ghs_live@github.com/acme/web.git",
            ref: "main",
            dest: "web",
            primary: true,
          },
        ],
        agent: { platform: "test" },
      },
      registry,
      {},
    );

    expect(r.ok).toBe(true);
  });
});

// Both routes share validateWorkspace, so each rule is pinned from the initialise
// and the prepare side: a snapshot build and a task boot must not disagree about
// what an env map means.
describe.each([
  {
    route: "validate",
    run: (extra: Record<string, unknown>) => validate({ ...okInput, ...extra }, registry, {}),
  },
  {
    route: "validatePrepare",
    run: (extra: Record<string, unknown>) =>
      validatePrepare({ ...preparePayload, ...extra }, {}),
  },
])("env and secrets ($route)", ({ run }) => {
  const errorsOf = (extra: Record<string, unknown>) => {
    const r = run(extra);
    if (r.ok) throw new Error("expected validation to fail");
    return r.errors;
  };

  it("defaults both to empty", () => {
    const r = run({});

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.env).toEqual({});
      expect(r.manifest.secrets).toEqual({});
    }
  });

  it("accepts string maps", () => {
    const r = run({ env: { NODE_ENV: "test" }, secrets: { NPM_TOKEN: "x" } });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.env).toEqual({ NODE_ENV: "test" });
      expect(r.manifest.secrets).toEqual({ NPM_TOKEN: "x" });
    }
  });

  it("rejects a non-object env", () => {
    expect(errorsOf({ env: "x" })).toEqual([
      { field: "env", reason: "must be an object of string values" },
    ]);
  });

  it("rejects an array secrets", () => {
    expect(errorsOf({ secrets: ["A"] })).toEqual([
      { field: "secrets", reason: "must be an object of string values" },
    ]);
  });

  it("rejects a non-string value and names only the key", () => {
    const errors = errorsOf({ env: { A: 1 } });

    expect(errors).toEqual([{ field: "env.A", reason: "must be a string" }]);
    expect(JSON.stringify(errors)).not.toContain("1");
  });

  it("rejects a bad key", () => {
    expect(errorsOf({ secrets: { "NODE ENV": "x" } })).toEqual([
      { field: "secrets.NODE ENV", reason: "is not a valid environment variable name" },
    ]);
  });

  it("never echoes a value, even when the key is also bad", () => {
    const errors = errorsOf({ env: { "9X": "hunter2" }, secrets: { B: { nested: "hunter2" } } });

    expect(errors.map((e) => e.field)).toEqual(["env.9X", "secrets.B"]);
    expect(JSON.stringify(errors)).not.toContain("hunter2");
  });

  it("rejects a key present in both", () => {
    expect(errorsOf({ env: { X: "1" }, secrets: { X: "2" } })).toEqual([
      { field: "secrets.X", reason: "also set in env" },
    ]);
  });

  // `key in env` walks the prototype chain, so these would be falsely "also set in env".
  it.each(["toString", "constructor", "valueOf", "hasOwnProperty"])(
    "accepts a secret named %s when env does not define it",
    (name) => {
      const r = run({ env: { NODE_ENV: "test" }, secrets: { [name]: "x" } });

      expect(r.ok).toBe(true);
    },
  );
});
