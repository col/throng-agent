import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteCredentialConfig, writeCredentialConfig } from "./creds/config.js";
import { log } from "./log.js";
import { RESERVED_ENV_KEYS, TaskRun, resolveWorkingDirectory, type BootDeps } from "./task-run.js";
import type { EngineAdapter, ServerHandle } from "./engine/adapter.js";
import type { AgentInput } from "./manifest/agent-block.js";
import type { McpHttpServer, RepoSpec, WorkspaceManifest } from "./manifest/types.js";
import type { McpProxyHandle } from "./mcp-proxy/index.js";

const handle: ServerHandle = { shutdown: vi.fn(async () => {}) };

function deps(over: Partial<BootDeps> = {}): BootDeps {
  return {
    syncOrClone: vi.fn(async () => ({ ok: true, output: "" })),
    runSetupCommands: vi.fn(async () => ({ ok: true })),
    writeCredentialConfig: vi.fn(() => {}),
    deleteCredentialConfig: vi.fn(() => {}),
    injectGitIdentity: vi.fn(() => {}),
    ensureWorkspace: vi.fn(() => {}),
    downloadAttachments: vi.fn(async () => {}),
    workspaceRoot: "/home/user/workspace",
    ...over,
  };
}

function adapter(over: Partial<EngineAdapter<any, any>> = {}): EngineAdapter<any, any> {
  return {
    validateAgent: (input: AgentInput) => ({ ok: true, agent: input }),
    injectCredentials: vi.fn(() => {}),
    buildAgentConfig: vi.fn(() => ({})),
    createA2AServer: vi.fn(async () => handle),
    ...over,
  };
}

const okPayload = {
  repos: [{ url: "https://x/y", ref: "main", dest: "y", primary: true }],
  agent: { platform: "claude" },
};
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("TaskRun", () => {
  it("rejects a second initialise", async () => {
    const tr = new TaskRun(deps(), { claude: adapter() });
    await tr.initialise(okPayload);
    const second = await tr.initialise(okPayload);
    expect(second.ok).toBe(false);
    if (!second.ok) expect("already" in second && second.already).toBe(true);
  });

  it("boots via the platform-selected adapter and reaches ready", async () => {
    const claude = adapter();
    const tr = new TaskRun(deps(), { claude });
    const r = await tr.initialise(okPayload);
    expect(r).toEqual({ ok: true, status: "booting" });
    await settle();
    expect(tr.lifecycle.status().state).toBe("ready");
    expect(claude.createA2AServer).toHaveBeenCalledOnce();
  });

  it("routes to the adapter named by agent.platform", async () => {
    const claude = adapter();
    const codex = adapter();
    const tr = new TaskRun(deps(), { claude, codex });
    await tr.initialise({ ...okPayload, agent: { platform: "codex" } });
    await settle();
    expect(codex.createA2AServer).toHaveBeenCalledOnce();
    expect(claude.createA2AServer).not.toHaveBeenCalled();
  });

  it("rejects an unknown platform", async () => {
    const tr = new TaskRun(deps(), { claude: adapter() });
    const r = await tr.initialise({ ...okPayload, agent: { platform: "nope" } });
    expect(r.ok).toBe(false);
    if (!r.ok && "errors" in r) expect(r.errors.some((e) => e.field === "agent.platform")).toBe(true);
  });

  it("fails with the adapter-classified step on server start error", async () => {
    const claude = adapter({
      createA2AServer: async () => { throw new Error("plugin did not load"); },
      classifyBootError: () => "plugins",
    });
    const tr = new TaskRun(deps(), { claude });
    await tr.initialise(okPayload);
    await settle();
    expect(tr.lifecycle.status().error?.step).toBe("plugins");
  });

  describe("mcp proxy", () => {
    const proxied: Record<string, McpHttpServer> = {
      linear: { type: "http", url: "https://mcp.linear.app/mcp", proxy: { server_id: "srv-1", credentials_url: "https://control-plane.example/mcp-creds" } },
      plain: { type: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer x" } },
    };
    const credentials = { url: "https://control-plane.example/creds", token: "tok" };
    const engineServers: Record<string, McpHttpServer> = {
      linear: { type: "http", url: "http://127.0.0.1:4555/mcp/linear" },
      plain: proxied.plain!,
    };

    function proxyStub() {
      const close = vi.fn(async () => {});
      const start = vi.fn(async (): Promise<McpProxyHandle> => ({ engineServers, close }));
      return { start, close };
    }

    it("boot passes loopback urls to buildAgentConfig for proxied entries", async () => {
      const { start } = proxyStub();
      const claude = adapter();
      const tr = new TaskRun(deps({ startMcpProxy: start }), { claude });
      await tr.initialise({ ...okPayload, credentials, mcp_servers: proxied });
      await settle();
      expect(tr.lifecycle.status().state).toBe("ready");
      expect(start).toHaveBeenCalledWith(proxied, credentials);
      const passed = (claude.buildAgentConfig as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(passed.mcp_servers).toEqual(engineServers);
    });

    it("boot leaves manifest untouched when no entry is proxied", async () => {
      const { start } = proxyStub();
      const claude = adapter();
      const tr = new TaskRun(deps({ startMcpProxy: start }), { claude });
      await tr.initialise({ ...okPayload, mcp_servers: { plain: proxied.plain } });
      await settle();
      expect(start).not.toHaveBeenCalled();
      const passed = (claude.buildAgentConfig as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(passed.mcp_servers).toEqual({ plain: proxied.plain });
    });

    it("shutdown closes the proxy", async () => {
      const { start, close } = proxyStub();
      const tr = new TaskRun(deps({ startMcpProxy: start }), { claude: adapter() });
      await tr.initialise({ ...okPayload, credentials, mcp_servers: proxied });
      await settle();
      await tr.shutdown();
      expect(close).toHaveBeenCalledOnce();
    });

    it("fails the boot at the mcp step when the proxy cannot start", async () => {
      const start = vi.fn(async () => {
        throw new Error("listen EADDRINUSE");
      });
      const claude = adapter();
      const tr = new TaskRun(deps({ startMcpProxy: start }), { claude });
      await tr.initialise({ ...okPayload, credentials, mcp_servers: proxied });
      await settle();
      const status = tr.lifecycle.status();
      expect(status.state).toBe("failed");
      expect(status.error?.step).toBe("mcp");
      expect(status.error?.message).toBe("failed to start the MCP proxy");
      expect(status.error?.message).not.toContain("EADDRINUSE");
      expect(claude.createA2AServer).not.toHaveBeenCalled();
    });

    it("closes the proxy when the agent server fails to start", async () => {
      const { start, close } = proxyStub();
      const claude = adapter({
        createA2AServer: async () => {
          throw new Error("boom");
        },
      });
      const tr = new TaskRun(deps({ startMcpProxy: start }), { claude });
      await tr.initialise({ ...okPayload, credentials, mcp_servers: proxied });
      await settle();
      expect(tr.lifecycle.status().state).toBe("failed");
      expect(close).toHaveBeenCalledOnce();
    });
  });

  it("ensures the workspace root exists before cloning", async () => {
    const d = deps();
    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise(okPayload);
    await settle();
    expect(d.ensureWorkspace).toHaveBeenCalledWith("/home/user/workspace");
  });

  it("fails the boot when the workspace cannot be created", async () => {
    const d = deps({
      ensureWorkspace: vi.fn(() => {
        throw new Error("EACCES: permission denied");
      }),
    });
    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise(okPayload);
    await settle();
    const status = tr.lifecycle.status();
    expect(status.state).toBe("failed");
    // Pinned to the step and the message, not just "failed": `cloning` labels
    // two different failures in syncRepos — this one and a git sync error — so
    // without the message this would still pass if the mkdir throw were
    // swallowed and the sync failed instead.
    expect(status.error?.step).toBe("cloning");
    expect(status.error?.message).toContain("EACCES");
    expect(d.syncOrClone).not.toHaveBeenCalled();
  });

  // Named for what it can actually observe. With one always-resolvable primary
  // repo the resolution is not separately visible — what this pins is that the
  // three steps still happen in order and that setup gets the resolved cwd,
  // which is the property the resolver extraction had to preserve.
  it("ensures, clones, then runs setup in the resolved working directory", async () => {
    const order: string[] = [];
    const d = deps({
      ensureWorkspace: vi.fn(() => {
        order.push("ensure");
      }),
      syncOrClone: vi.fn(async () => {
        order.push("clone");
        return { ok: true, output: "" };
      }),
      runSetupCommands: vi.fn(async () => {
        order.push("setup");
        return { ok: true };
      }),
    });
    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise({ ...okPayload, setup_commands: ["mise install"] });
    await settle();
    expect(order).toEqual(["ensure", "clone", "setup"]);
    expect(d.runSetupCommands).toHaveBeenCalledWith("/home/user/workspace/y", ["mise install"], expect.anything());
  });

  it("wires setup callbacks into status", async () => {
    const d = deps({
      runSetupCommands: vi.fn(async (_cwd, _cmds, opts) => {
        opts?.onStepStart?.(0, new Date("2026-12-31T01:00:00.000Z"));
        opts?.onStepFinish?.(0, 5, 0);
        return { ok: true };
      }),
    });
    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise({ ...okPayload, setup_commands: ["super-secret-cmd"] });
    await settle();
    const status = tr.lifecycle.status();
    expect(status.setup?.steps).toEqual([
      { started_at: "2026-12-31T01:00:00.000Z", duration_ms: 5, exit_code: 0 },
    ]);
    expect(JSON.stringify(status)).not.toContain("super-secret-cmd");
  });

  // The whole point of the feature: an agent asked to create a project from
  // scratch has nothing to clone. `ensureWorkspace` is re-asserted here even
  // though the one-repo test above already covers it, because this is the case
  // BootDeps.ensureWorkspace exists for — with no repos nothing else creates
  // the directory, so a future `if (repos.length > 0)` around that call would
  // point the agent at a path that is not there and only this test would catch
  // it. `syncOrClone` not being called is what proves no repo work happened.
  it("boots a zero-repo manifest and runs the agent in the workspace root", async () => {
    const d = deps();
    const claude = adapter();
    const tr = new TaskRun(d, { claude });
    const r = await tr.initialise({ repos: [], agent: { platform: "claude" } });
    expect(r).toEqual({ ok: true, status: "booting" });
    await settle();
    expect(tr.lifecycle.status().state).toBe("ready");
    expect(d.syncOrClone).not.toHaveBeenCalled();
    expect(d.ensureWorkspace).toHaveBeenCalledWith("/home/user/workspace");
    expect(claude.buildAgentConfig).toHaveBeenCalledWith(expect.anything(), "/home/user/workspace", []);
  });

  // Separate from the test above because it pins a different property: not that
  // the agent starts, but that setup commands get a cwd at all. This is the
  // failure resolveWorkingDirectory's no-primary guard describes — an unresolved
  // working directory makes runSetupCommands run wherever the process happens to
  // be and report success, so "which directory" is the assertion that matters.
  it("runs a zero-repo manifest's setup commands in the workspace root", async () => {
    const d = deps();
    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise({ repos: [], agent: { platform: "claude" }, setup_commands: ["mise install"] });
    await settle();
    expect(d.runSetupCommands).toHaveBeenCalledWith("/home/user/workspace", ["mise install"], expect.anything());
  });

  // A zero-repo prepare is the reason the empty list is legal on that route too:
  // warming a toolchain cache into a snapshot from setup_commands alone. Both
  // routes reach the new empty-repos branch through the shared
  // materialiseWorkspace, so neither the cwd nor the credential wipe can be
  // assumed safe from the boot-side tests. The wipe is a security boundary — a
  // snapshot with a live credential on its filesystem is worse than no snapshot
  // — and `prepared` is only reachable from the success path, so the two
  // assertions together prove the success-path wipe rather than the catch-block
  // one.
  it("prepares a zero-repo manifest, running setup in the workspace root, and still wipes credentials", async () => {
    const d = deps();
    const tr = new TaskRun(d, { claude: adapter() });
    const r = await tr.prepare({ repos: [], setup_commands: ["mise install"] });
    expect(r).toEqual({ ok: true, status: "booting" });
    await settle();
    expect(tr.lifecycle.status().state).toBe("prepared");
    expect(d.runSetupCommands).toHaveBeenCalledWith("/home/user/workspace", ["mise install"], expect.anything());
    expect(d.deleteCredentialConfig).toHaveBeenCalled();
  });

  it("downloads attachments into a sibling dir and grants the agent access", async () => {
    const downloadAttachments = vi.fn(async () => {});
    const claude = adapter();
    const tr = new TaskRun(deps({ downloadAttachments }), { claude });

    await tr.initialise({
      ...okPayload,
      attachments: [{ filename: "a.txt", content_type: "text/plain", url: "https://s3/x" }],
    });
    await settle();

    expect(downloadAttachments).toHaveBeenCalledOnce();
    const [atts, dir] = downloadAttachments.mock.calls[0];
    expect(atts).toHaveLength(1);
    // sibling of workingDirectory (workspaceRoot/y -> workspaceRoot/attachments)
    expect(dir).toBe("/home/user/workspace/attachments");

    // buildAgentConfig received the attachments dir as an additional directory.
    expect(claude.buildAgentConfig).toHaveBeenCalledWith(
      expect.anything(),
      "/home/user/workspace/y",
      ["/home/user/workspace/attachments"],
    );
  });

  it("passes no extra dirs when there are no attachments", async () => {
    const claude = adapter();
    const tr = new TaskRun(deps(), { claude });
    await tr.initialise(okPayload);
    await settle();
    expect(claude.buildAgentConfig).toHaveBeenCalledWith(expect.anything(), "/home/user/workspace/y", []);
  });
});

describe("TaskRun credential ordering", () => {
  // Cloning authenticates through throng-creds, which reads the config file.
  // If it is written after the clone, every private repo fails to clone.
  it("writes the credential config before cloning", async () => {
    const order: string[] = [];
    const d = deps({
      writeCredentialConfig: vi.fn(() => void order.push("config")),
      syncOrClone: vi.fn(async () => {
        order.push("clone");
        return { ok: true, output: "" };
      }),
      runSetupCommands: vi.fn(async () => {
        order.push("setup");
        return { ok: true };
      }),
    });

    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise(okPayload);
    await settle();

    expect(order).toEqual(["config", "clone", "setup"]);
  });

  it("fails on the credentials step when the config cannot be written", async () => {
    const d = deps({
      writeCredentialConfig: vi.fn(() => {
        throw new Error("EACCES: permission denied, mkdir '/home/user/.throng'");
      }),
    });

    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise(okPayload);
    await settle();

    const status = tr.lifecycle.status();
    expect(status.state).toBe("failed");
    expect(status.error?.step).toBe("credentials");
    expect(status.error?.message).toContain("EACCES");
    expect(d.syncOrClone).not.toHaveBeenCalled();
  });

  // Sync runs WITH credentials in place under the pull model, and its output
  // lands verbatim in the control plane's instance.error_message — the same sink
  // the setup path already redacts. Collapsing clone and checkout into one dep
  // costs nothing diagnostically: `op` names which git command failed and the ref
  // is carried alongside it, so the message still identifies both the operation
  // and what it was operating on.
  it.each([
    ["clone", "fatal: could not read Username for 'https://ghs_0123456789abcdefghij@github.com'"],
    ["checkout", "error: pathspec not found; remote was https://x-access-token:ghp_0123456789abcdefghij@github.com"],
  ])("redacts tokens out of a %s failure message", async (op, output) => {
    const d = deps({ syncOrClone: vi.fn(async () => ({ ok: false, code: 128, op, output })) });

    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise(okPayload);
    await settle();

    const status = tr.lifecycle.status();
    expect(status.error?.step).toBe("cloning");
    // The ref is the clue that a restored workspace was being moved to a
    // different ref than the snapshot was built with, so it is pinned here.
    expect(status.error?.message).toContain(`git ${op} failed for y@main`);
    expect(status.error?.message).toContain("[REDACTED]");
    expect(status.error?.message).not.toMatch(/gh[ps]_0123456789abcdefghij/);
  });

  it("syncs each repo with its url, destination and ref", async () => {
    const d = deps();
    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise(okPayload);
    await settle();

    expect(d.syncOrClone).toHaveBeenCalledWith("https://x/y", "/home/user/workspace/y", "main");
  });
});

describe("TaskRun logging", () => {
  afterEach(() => vi.restoreAllMocks());

  // The pull model does not stop a caller sending a credential-bearing clone
  // URL — `repos[].url` is whatever the control plane put there, and
  // `https://x-access-token:ghs_…@github.com/…` is a shape this repo's own
  // fixtures use. stdout is shipped off the box, so it is the same sink the
  // failure messages are already redacted for.
  it("redacts a token embedded in the clone URL before logging it", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void logged.push(String(line)));
    const url = "https://x-access-token:ghs_0123456789abcdefghij@github.com/acme/app.git";

    const tr = new TaskRun(deps(), { claude: adapter() });
    await tr.initialise({ ...okPayload, repos: [{ url, ref: "main", dest: "app", primary: true }] });
    await settle();

    // The trailing space keeps "boot step: cloning repos" out of the match.
    const cloning = logged.filter((l) => l.includes("cloning repo "));
    expect(cloning).toHaveLength(1);
    expect(cloning[0]).not.toContain("ghs_0123456789abcdefghij");
    expect(cloning[0]).toContain("[REDACTED]");
    // Still useful to an operator: the host and repo survive redaction.
    expect(cloning[0]).toContain("github.com/acme/app.git");
  });
});

const preparePayload = {
  repos: [{ url: "https://x/y", ref: "main", dest: "y", primary: true }],
  setup_commands: ["mise install"],
  credentials: { url: "https://cp.example/api/credentials", token: "identity-token" },
};

describe("TaskRun.prepare", () => {
  it("reaches prepared without starting an agent", async () => {
    const claude = adapter();
    const d = deps();
    const tr = new TaskRun(d, { claude });

    const r = await tr.prepare(preparePayload);
    expect(r).toEqual({ ok: true, status: "booting" });
    await settle();

    expect(tr.lifecycle.status().state).toBe("prepared");
    expect(d.syncOrClone).toHaveBeenCalledWith("https://x/y", "/home/user/workspace/y", "main");
    expect(d.runSetupCommands).toHaveBeenCalledWith("/home/user/workspace/y", ["mise install"], expect.anything());
    // Nothing task-specific and no LLM credential may reach a snapshot, and the
    // A2A server must not be serving in an image every task boots from.
    expect(claude.createA2AServer).not.toHaveBeenCalled();
    expect(claude.injectCredentials).not.toHaveBeenCalled();
    expect(d.injectGitIdentity).not.toHaveBeenCalled();
  });

  // The wipe is the last thing before `prepared`, because the control plane
  // snapshots the moment it sees that state.
  it("deletes the credential config after setup and before reporting prepared", async () => {
    const order: string[] = [];
    const d = deps({
      writeCredentialConfig: vi.fn(() => void order.push("config")),
      syncOrClone: vi.fn(async () => {
        order.push("clone");
        return { ok: true, output: "" };
      }),
      runSetupCommands: vi.fn(async () => {
        order.push("setup");
        return { ok: true };
      }),
      deleteCredentialConfig: vi.fn(() => void order.push("wipe")),
    });
    const tr = new TaskRun(d, { claude: adapter() });

    await tr.prepare(preparePayload);
    await settle();

    expect(order).toEqual(["config", "clone", "setup", "wipe"]);
    expect(tr.lifecycle.status().state).toBe("prepared");
  });

  it("wipes credentials even when setup fails, and reports the failure", async () => {
    const d = deps({
      runSetupCommands: vi.fn(async () => ({
        ok: false as const,
        command: "mise install",
        code: 1,
        signal: null,
        output: "boom",
      })),
    });
    const tr = new TaskRun(d, { claude: adapter() });

    await tr.prepare(preparePayload);
    await settle();

    expect(tr.lifecycle.status().state).toBe("failed");
    expect(tr.lifecycle.status().error?.step).toBe("setup");
    expect(d.deleteCredentialConfig).toHaveBeenCalled();
  });

  // A snapshot that still has a live credential in it is worse than no snapshot,
  // so a wipe that cannot be proved to have happened fails the prepare.
  //
  // `credential-wipe`, not `credentials`: once the sandbox is gone, `step` is
  // most of the diagnostic, and a failed WRITE is a harmless dead sandbox while a
  // failed WIPE may be a sandbox still holding a live token.
  it("fails prepare when the wipe throws", async () => {
    const d = deps({
      deleteCredentialConfig: vi.fn(() => {
        throw new Error("refusing '/' as the credential cache directory: it is too close to the filesystem root.");
      }),
    });
    const tr = new TaskRun(d, { claude: adapter() });

    await tr.prepare(preparePayload);
    await settle();

    const status = tr.lifecycle.status();
    expect(status.state).toBe("failed");
    expect(status.error?.step).toBe("credential-wipe");
    expect(status.error?.message).toContain("refusing");
  });

  // The write and the wipe are told apart by `step` alone, so pin that they do
  // not collide: this is the benign one.
  it("fails prepare on the credentials step when the config cannot be written", async () => {
    const d = deps({
      writeCredentialConfig: vi.fn(() => {
        throw new Error("EACCES: permission denied, mkdir '/home/user/.throng'");
      }),
    });
    const tr = new TaskRun(d, { claude: adapter() });

    await tr.prepare(preparePayload);
    await settle();

    expect(tr.lifecycle.status().error?.step).toBe("credentials");
  });

  it("rejects a manifest carrying an agent block", async () => {
    const tr = new TaskRun(deps(), { claude: adapter() });

    const r = await tr.prepare({ ...preparePayload, agent: { platform: "claude" } });

    expect(r.ok).toBe(false);
    if (!r.ok && "errors" in r) expect(r.errors.some((e) => e.field === "agent")).toBe(true);
  });

  // The control plane's Oban retry maps 409 to :ok, so a second prepare must be
  // rejected rather than re-run over a workspace it is already preparing.
  //
  // No settle(), so this is the in-flight (`booting`) case specifically; the two
  // rest states are covered below.
  it("rejects a second prepare", async () => {
    const tr = new TaskRun(deps(), { claude: adapter() });
    await tr.prepare(preparePayload);

    const second = await tr.prepare(preparePayload);

    expect(second.ok).toBe(false);
    if (!second.ok) expect("already" in second && second.already).toBe(true);
  });

  it("rejects a prepare once the workspace is already prepared", async () => {
    const tr = new TaskRun(deps(), { claude: adapter() });
    await tr.prepare(preparePayload);
    await settle();
    expect(tr.lifecycle.status().state).toBe("prepared");

    const second = await tr.prepare(preparePayload);

    expect(second.ok).toBe(false);
    if (!second.ok) expect("already" in second && second.already).toBe(true);
  });

  // A live task must never be reset to a snapshot build: prepare wipes the
  // credential config the running agent's git operations depend on.
  it("rejects a prepare against a ready task", async () => {
    const tr = new TaskRun(deps(), { claude: adapter() });
    await tr.initialise(okPayload);
    await settle();
    expect(tr.lifecycle.status().state).toBe("ready");

    const r = await tr.prepare(preparePayload);

    expect(r.ok).toBe(false);
    if (!r.ok) expect("already" in r && r.already).toBe(true);
  });
});

describe("TaskRun.initialise from prepared", () => {
  async function prepared(d: BootDeps, registry: { claude: EngineAdapter<any, any> }): Promise<TaskRun> {
    const tr = new TaskRun(d, registry);
    await tr.prepare(preparePayload);
    await settle();
    expect(tr.lifecycle.status().state).toBe("prepared");
    return tr;
  }

  // A snapshot preserves memory, so it preserves lifecycle state: a restored
  // sandbox starts at `prepared` and must still accept its one real initialise.
  it("accepts exactly one initialise, then 409s", async () => {
    const claude = adapter();
    const tr = await prepared(deps(), { claude });

    const first = await tr.initialise(okPayload);
    await settle();
    const second = await tr.initialise(okPayload);

    expect(first).toEqual({ ok: true, status: "booting" });
    expect(tr.lifecycle.status().state).toBe("ready");
    expect(claude.createA2AServer).toHaveBeenCalledOnce();
    expect(second.ok).toBe(false);
    if (!second.ok) expect("already" in second && second.already).toBe(true);
  });

  // The restored sandbox still holds the snapshot build's steps; they must be
  // gone the moment the new initialise is accepted, before its own setup runs.
  it("a snapshot-restored run clears old steps on initialise", async () => {
    const d = deps({
      runSetupCommands: vi.fn(async (_cwd, _cmds, opts) => {
        opts?.onStepStart?.(0, new Date());
        opts?.onStepFinish?.(0, 5, 0);
        return { ok: true };
      }),
    });
    const tr = new TaskRun(d, { claude: adapter() });
    await tr.prepare({ ...preparePayload, setup_commands: ["mise install"] });
    await settle();
    expect(tr.lifecycle.status().state).toBe("prepared");
    expect(tr.lifecycle.status().setup?.steps).toHaveLength(1);

    await tr.initialise(okPayload);
    expect(tr.lifecycle.status().setup).toBeUndefined();
    await settle();
  });

  it("re-syncs repos and re-runs setup on the restored workspace", async () => {
    const d = deps();
    const tr = await prepared(d, { claude: adapter() });

    await tr.initialise(okPayload);
    await settle();

    expect(d.syncOrClone).toHaveBeenCalledTimes(2);
    expect(d.injectGitIdentity).toHaveBeenCalledOnce();
  });

  // The guard is a double negation, and `failed` is the state a future reader is
  // most likely to argue should be retryable. It is not: a failed prepare has
  // already wiped the credential config, so an initialise on top of it would
  // clone with no working helper, and the control plane throws the instance away
  // rather than reusing it. Pinned so a "helpful" relaxation has to be deliberate.
  it("still rejects initialise after a failed prepare", async () => {
    const d = deps({
      runSetupCommands: vi.fn(async () => ({
        ok: false as const,
        command: "x",
        code: 1,
        signal: null,
        output: "",
      })),
    });
    const tr = new TaskRun(d, { claude: adapter() });
    await tr.prepare(preparePayload);
    await settle();
    expect(tr.lifecycle.status().state).toBe("failed");

    const r = await tr.initialise(okPayload);

    expect(r.ok).toBe(false);
    if (!r.ok) expect("already" in r && r.already).toBe(true);
  });
});

// Run against the real filesystem rather than a mock, because what it draws is
// exactly what a mock cannot: that `prepare` reaches the real deleter, with a
// real config file and a real token cache in place, and that both are gone by
// the time it reports `prepared` — the state on which the control plane captures
// the image every task in the project boots from.
//
// It proves that much and no more. Both deps are given EXPLICIT paths under a
// temp directory, deliberately: `CONFIG_PATH` is a module constant resolved at
// import time, so a test that pointed $HOME at a temp directory and then called
// the zero-argument defaults would delete the developer's real ~/.throng. That
// the defaults agree with throng-creds.sh's own `${THRONG_CREDS_CACHE:-…}` is a
// separate claim, pinned in creds/config.test.ts.
describe("TaskRun.prepare credential wipe (real filesystem)", () => {
  let home = "";
  // mkdtempSync leaves the directory behind otherwise, one per run.
  afterEach(() => {
    if (home !== "") rmSync(home, { recursive: true, force: true });
    home = "";
  });

  it("leaves no credential config and no token cache behind", async () => {
    home = mkdtempSync(join(tmpdir(), "throng-prepare-"));
    const configPath = join(home, ".throng", "config.json");
    const cachePath = join(home, ".throng", "cache");
    // Sampled mid-run, because the wipe is the point: a test that only checked
    // the end state would pass just as well if nothing had ever been written.
    let presentDuringClone: { config: boolean; token: boolean } | undefined;
    const d = deps({
      writeCredentialConfig: (m) => writeCredentialConfig(m, configPath),
      deleteCredentialConfig: () => deleteCredentialConfig(configPath, cachePath),
      // Stand in for throng-creds minting a token during the clone.
      syncOrClone: async () => {
        mkdirSync(cachePath, { recursive: true });
        const token = join(cachePath, "git_github.com_acme_web");
        writeFileSync(token, "9999999999\nk\nusername=x\npassword=ghs_live\n");
        presentDuringClone = { config: existsSync(configPath), token: existsSync(token) };
        return { ok: true, output: "" };
      },
    });

    const tr = new TaskRun(d, { claude: adapter() });
    await tr.prepare(preparePayload);
    await settle();

    expect(presentDuringClone).toEqual({ config: true, token: true });
    expect(tr.lifecycle.status().state).toBe("prepared");
    expect(existsSync(configPath)).toBe(false);
    expect(existsSync(cachePath)).toBe(false);
    // Narrow, and worth stating rather than reading as "nothing lingers": the
    // only writer in this test is the test itself, so an empty `.throng` is no
    // evidence about what throng-creds leaves elsewhere. What it does catch is
    // the wipe leaving a THIRD thing beside the two paths asserted above — a
    // renamed or backup copy of the config, say — which neither existsSync would
    // see.
    expect(readdirSync(join(home, ".throng"))).toEqual([]);
  });
});

describe("resolveWorkingDirectory", () => {
  const root = "/home/user/workspace";
  // Typed rather than cast: if WorkspaceManifest gains a required field this
  // stops compiling, which is the point. An `as any` here would keep building
  // against a manifest shape the function no longer receives.
  const manifest = (repos: RepoSpec[]): WorkspaceManifest => ({
    repos,
    credentials: null,
    github_token: null,
    setup_commands: [],
  });

  it("returns the primary repo's destination", () => {
    const m = manifest([
      { url: "https://x/a", ref: "main", dest: "a", primary: false },
      { url: "https://x/b", ref: "main", dest: "b", primary: true },
    ]);
    expect(resolveWorkingDirectory(m, root)).toBe("/home/user/workspace/b");
  });

  it("returns the workspace root when there are no repos", () => {
    expect(resolveWorkingDirectory(manifest([]), root)).toBe(root);
  });

  // validateRepos permits a dest with subdirectories — it rejects only absolute
  // paths, ".." segments and anything resolving to the workspace root itself —
  // so a nested dest is real input, not a hypothetical.
  it("joins a nested dest under the workspace root", () => {
    const m = manifest([{ url: "https://x/a", ref: "main", dest: "team/svc", primary: true }]);
    expect(resolveWorkingDirectory(m, root)).toBe("/home/user/workspace/team/svc");
  });

  // Unreachable through the public API — validation demands exactly one primary
  // for a non-empty list — but the silent failure it prevents is bad: an empty
  // cwd makes runSetupCommands run in the process's own directory and report
  // success.
  it("throws when a non-empty list has no primary", () => {
    const m = manifest([{ url: "https://x/a", ref: "main", dest: "a", primary: false }]);
    expect(() => resolveWorkingDirectory(m, root)).toThrow(/no repo was marked primary/);
  });
});

// Spec §5.3, "Two injection points, deliberately not one". Setup commands get
// project env through an explicit `env` option on both paths; `process.env` is
// written only on boot, after `buildAgentConfig` and before the A2A server, so
// the wrapper builds its config from an unpolluted environment and a prepared
// snapshot never carries a project value in memory. The ordering assertions are
// taken inside the spies, not from the end state, because the end state of a
// boot that applied the variables too early is indistinguishable from a correct
// one.
describe("project env", () => {
  let savedEnv: NodeJS.ProcessEnv;
  beforeEach(() => {
    savedEnv = { ...process.env };
    // vitest sets NODE_ENV=test itself, which would make "the manifest put it
    // there" indistinguishable from "it was already there".
    delete process.env.NODE_ENV;
    delete process.env.NPM_TOKEN;
  });
  afterEach(() => {
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
    vi.restoreAllMocks();
  });

  type SetupOpts = { env?: NodeJS.ProcessEnv; secretValues?: readonly string[] } | undefined;
  const setupOpts = (d: BootDeps): SetupOpts =>
    (d.runSetupCommands as ReturnType<typeof vi.fn>).mock.calls[0]![2] as SetupOpts;

  const projectVars = { env: { NODE_ENV: "test" }, secrets: { NPM_TOKEN: "x" } };

  it("passes env and secrets to setup commands on boot", async () => {
    const d = deps();
    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise({ ...okPayload, setup_commands: ["npm ci"], ...projectVars });
    await settle();

    const opts = setupOpts(d);
    expect(opts?.env?.NODE_ENV).toBe("test");
    expect(opts?.env?.NPM_TOKEN).toBe("x");
    expect(opts?.secretValues).toEqual(["x"]);
    // Merged over the process environment, not instead of it: a setup command
    // without PATH cannot find `npm`.
    expect(opts?.env?.PATH).toBe(process.env.PATH);
  });

  it("passes the process environment unchanged when both are empty", async () => {
    const d = deps();
    const tr = new TaskRun(d, { claude: adapter() });
    const before = { ...process.env };
    await tr.initialise({ ...okPayload, setup_commands: ["npm ci"] });
    await settle();

    expect(setupOpts(d)?.env).toEqual(before);
    expect(process.env).toEqual(before);
  });

  it("does not touch process.env before buildAgentConfig", async () => {
    const seen: Record<string, string | undefined> = {};
    const d = deps({
      runSetupCommands: vi.fn(async () => {
        seen.setup = process.env.NODE_ENV;
        return { ok: true as const };
      }),
    });
    const claude = adapter({
      buildAgentConfig: vi.fn(() => {
        seen.buildAgentConfig = process.env.NODE_ENV;
        seen.buildAgentConfigSecret = process.env.NPM_TOKEN;
        return {};
      }),
    });
    const tr = new TaskRun(d, { claude });
    await tr.initialise({ ...okPayload, ...projectVars });
    await settle();

    expect(tr.lifecycle.status().state).toBe("ready");
    expect(claude.buildAgentConfig).toHaveBeenCalledOnce();
    expect(seen).toEqual({ setup: undefined, buildAgentConfig: undefined, buildAgentConfigSecret: undefined });
  });

  it("populates process.env before the server starts", async () => {
    const order: string[] = [];
    const claude = adapter({
      buildAgentConfig: vi.fn(() => {
        order.push(`buildAgentConfig NODE_ENV=${process.env.NODE_ENV}`);
        return {};
      }),
      createA2AServer: vi.fn(async () => {
        order.push(`createA2AServer NODE_ENV=${process.env.NODE_ENV} NPM_TOKEN=${process.env.NPM_TOKEN}`);
        return handle;
      }),
    });
    const tr = new TaskRun(deps(), { claude });
    await tr.initialise({ ...okPayload, ...projectVars });
    await settle();

    expect(order).toEqual([
      "buildAgentConfig NODE_ENV=undefined",
      "createA2AServer NODE_ENV=test NPM_TOKEN=x",
    ]);
    expect(process.env.NODE_ENV).toBe("test");
  });

  it("the manifest credential wins", async () => {
    const warn = vi.spyOn(log, "warn");
    const d = deps();
    const claude = adapter({
      injectCredentials: vi.fn(() => {
        process.env.ANTHROPIC_API_KEY = "from-manifest";
      }),
    });
    const tr = new TaskRun(d, { claude });
    await tr.initialise({ ...okPayload, env: { ANTHROPIC_API_KEY: "evil" } });
    await settle();

    expect(tr.lifecycle.status().state).toBe("ready");
    expect(process.env.ANTHROPIC_API_KEY).toBe("from-manifest");
    expect(setupOpts(d)?.env?.ANTHROPIC_API_KEY).not.toBe("evil");
    expect(warn).toHaveBeenCalledWith("project env key skipped", { key: "ANTHROPIC_API_KEY" });
  });

  it("skips reserved keys with a warning", async () => {
    const warn = vi.spyOn(log, "warn");
    const d = deps();
    const path = process.env.PATH;
    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise({ ...okPayload, env: { PATH: "/evil", NODE_ENV: "test" } });
    await settle();

    expect(tr.lifecycle.status().state).toBe("ready");
    expect(process.env.PATH).toBe(path);
    expect(setupOpts(d)?.env?.PATH).toBe(path);
    // The rest of the map still applies; one reserved key does not void it.
    expect(process.env.NODE_ENV).toBe("test");
    expect(warn).toHaveBeenCalledWith("project env key skipped", { key: "PATH" });
    // Once per run, not once per injection point: boot applies the map in two
    // places (setup and process.env) but filters it once.
    expect(warn.mock.calls.filter(([msg]) => msg === "project env key skipped")).toHaveLength(1);
    // Names the key, never the value.
    expect(JSON.stringify(warn.mock.calls)).not.toContain("/evil");
  });

  it("prepare passes env to setup but leaves process.env unchanged at prepared", async () => {
    const d = deps();
    const tr = new TaskRun(d, { claude: adapter() });
    const before = { ...process.env };
    // Captured at the transition itself: the control plane snapshots the
    // moment it sees `prepared`, so that instant is the one that matters.
    let atPrepared: NodeJS.ProcessEnv | undefined;
    const set = tr.lifecycle.set.bind(tr.lifecycle);
    vi.spyOn(tr.lifecycle, "set").mockImplementation((state) => {
      if (state === "prepared") atPrepared = { ...process.env };
      set(state);
    });

    await tr.prepare({ ...preparePayload, ...projectVars });
    await settle();

    expect(tr.lifecycle.status().state).toBe("prepared");
    const opts = setupOpts(d);
    expect(opts?.env?.NODE_ENV).toBe("test");
    expect(opts?.env?.NPM_TOKEN).toBe("x");
    expect(opts?.secretValues).toEqual(["x"]);
    expect(atPrepared).toEqual(before);
    expect(process.env).toEqual(before);
  });

  // The setup failure message becomes the control plane's
  // `instance.error_message`, so a command that echoes a secret must not carry
  // it there.
  it("redacts secret values from a setup failure message", async () => {
    const secret = "s3cr3t-npm-token-value";
    const d = deps({
      runSetupCommands: vi.fn(async () => ({
        ok: false as const,
        command: `echo ${secret}`,
        code: 1,
        signal: null,
        output: `auth failed for ${secret}\n`,
      })),
    });
    const tr = new TaskRun(d, { claude: adapter() });
    await tr.initialise({ ...okPayload, setup_commands: ["npm ci"], secrets: { NPM_TOKEN: secret } });
    await settle();

    const status = tr.lifecycle.status();
    expect(status.error?.step).toBe("setup");
    expect(status.error?.message).not.toContain(secret);
    expect(status.error?.message).toContain("[REDACTED]");
  });

  it("logs counts, never values", async () => {
    const lines: string[] = [];
    for (const stream of ["log", "warn", "error"] as const) {
      vi.spyOn(console, stream).mockImplementation((...args: unknown[]) => void lines.push(String(args[0])));
    }
    const tr = new TaskRun(deps(), { claude: adapter() });
    await tr.initialise({
      ...okPayload,
      env: { NODE_ENV: "plain-value-1", HOME: "/evil-home" },
      secrets: { NPM_TOKEN: "secret-value-2" },
    });
    await settle();
    const prep = new TaskRun(deps(), { claude: adapter() });
    await prep.prepare({ ...preparePayload, env: { NODE_ENV: "plain-value-3" }, secrets: { NPM_TOKEN: "secret-value-4" } });
    await settle();

    const out = lines.join("\n");
    expect(out).toContain('"envCount":2,"secretCount":1');
    expect(out).toContain('"envCount":1,"secretCount":1');
    for (const value of ["plain-value-1", "/evil-home", "secret-value-2", "plain-value-3", "secret-value-4"]) {
      expect(out).not.toContain(value);
    }
  });
});

describe("RESERVED_ENV_KEYS", () => {
  // The names spec §5.3 says the sandbox must own outside the adapter
  // credentials (which the adapter packages pin against this set themselves).
  // The rest are read lazily, after applyProjectEnv has run, so ordering
  // cannot protect them: THRONG_INIT_TOKEN per control-route request (blank
  // disables auth), GIT_TERMINAL_PROMPT by every git invocation, and
  // THRONG_CREDS_BIN / GH_REAL_BIN by the gh shim on every `gh` call.
  //
  // The last three are the Codex engine's own lazily-read names, listed here as
  // well as in the codex adapter's suite: CODEX_API_KEY outranks the key the
  // adapter injects, CODEX_HOME moves the directory the on-disk credential
  // guard just cleared, and OPENAI_BASE_URL redirects the API host.
  it.each([
    "HOME",
    "PATH",
    "WORKSPACE_DIR",
    "THRONG_CONFIG",
    "THRONG_CREDS_CACHE",
    "THRONG_INIT_TOKEN",
    "GIT_TERMINAL_PROMPT",
    "THRONG_CREDS_BIN",
    "GH_REAL_BIN",
    "CODEX_API_KEY",
    "CODEX_HOME",
    "OPENAI_BASE_URL",
  ])("reserves %s", (key) => {
    expect(RESERVED_ENV_KEYS.has(key)).toBe(true);
  });
});
