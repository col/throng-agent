import { describe, expect, it, vi } from "vitest";
import type { SetupOptions, SetupResult } from "./setup/setup.js";
import { main, type CliDeps } from "./cli.js";

// Every dependency is a fake, so no test starts a server, touches the filesystem
// or reads a package.json. `calls` records what main reached for.
function fakes(overrides: Partial<CliDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const deps: CliDeps = {
    start: vi.fn(async () => {}),
    setup: vi.fn(async (_o: SetupOptions): Promise<SetupResult> => ({ ok: true, missing: [], warnings: [] })),
    version: () => "9.9.9-test",
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    ...overrides,
  };
  return { deps, out, err };
}

describe("throng-agent CLI", () => {
  it("starts the server with no args", async () => {
    const { deps } = fakes();
    expect(await main([], deps)).toBe(0);
    expect(deps.start).toHaveBeenCalledTimes(1);
    expect(deps.setup).not.toHaveBeenCalled();
  });

  it("starts the server with start", async () => {
    const { deps } = fakes();
    expect(await main(["start"], deps)).toBe(0);
    expect(deps.start).toHaveBeenCalledTimes(1);
  });

  it("runs setup and maps ok to 0, not ok to 1", async () => {
    const ok = fakes();
    expect(await main(["setup"], ok.deps)).toBe(0);
    expect(ok.deps.setup).toHaveBeenCalledTimes(1);
    const opts = vi.mocked(ok.deps.setup).mock.calls[0][0];
    expect(opts.assetsDir).toMatch(/\/creds\/$/);
    expect(ok.deps.start).not.toHaveBeenCalled();

    const notOk = fakes({ setup: vi.fn(async () => ({ ok: false, missing: ["jq"], warnings: [] })) });
    expect(await main(["setup"], notOk.deps)).toBe(1);
  });

  it("returns 1 when setup throws", async () => {
    const { deps, err } = fakes({
      setup: vi.fn(async () => {
        throw new Error("EACCES: permission denied, open '/etc/gitconfig'");
      }),
    });
    expect(await main(["setup"], deps)).toBe(1);
    expect(err.join("\n")).toContain("EACCES: permission denied");
  });

  it("prints the version for --version and -v", async () => {
    for (const flag of ["--version", "-v"]) {
      const { deps, out } = fakes();
      expect(await main([flag], deps)).toBe(0);
      expect(out).toEqual(["9.9.9-test"]);
      expect(deps.start).not.toHaveBeenCalled();
    }
  });

  it("prints usage for --help", async () => {
    const { deps, out } = fakes();
    expect(await main(["--help"], deps)).toBe(0);
    expect(out.join("\n")).toContain("Usage:");
    expect(deps.start).not.toHaveBeenCalled();
  });

  it("rejects an unknown command", async () => {
    const { deps, out, err } = fakes();
    expect(await main(["deploy"], deps)).toBe(2);
    expect(err.join("\n")).toContain("Usage:");
    expect(out).toEqual([]);
    expect(deps.start).not.toHaveBeenCalled();
    expect(deps.setup).not.toHaveBeenCalled();
  });
});
