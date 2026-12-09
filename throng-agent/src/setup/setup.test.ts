import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runSetup, type SetupResult } from "./setup.js";

const ASSETS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../packages/core/src/creds");

const SHIM = readFileSync(join(ASSETS_DIR, "gh-shim.sh"), "utf8");

// Real binaries are found on the test process's own PATH, once, so a test's PATH
// can be a directory that holds exactly what that test declares present.
const REAL_PATH = (process.env.PATH ?? "").split(":");
function realBinary(name: string): string {
  for (const dir of REAL_PATH) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`test needs ${name} on the real PATH`);
}

// Utilities throng-creds.sh and gh-shim.sh run during the smoke check. They are
// not prerequisites setup reports on, so every test gets them.
const SCRIPT_UTILITIES = ["env", "cat", "mkdir", "rmdir", "rm", "date", "find", "sleep"];
const GIT_MANDATORY = ["git", "bash"];

const FAKE_GH = '#!/bin/sh\necho "gh version 0.0.0-test"\n';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Sandbox {
  root: string;
  bin: string;
  env: NodeJS.ProcessEnv;
  lines: string[];
  run(overrides?: { isRoot?: () => boolean }): Promise<SetupResult>;
}

// `present` names real binaries to symlink into the test's bin dir; `fake` names
// get a stub script instead (only gh needs one, since `gh --version` is all the
// smoke check asks of it).
function sandbox(present: string[], fake: string[] = []): Sandbox {
  const base = mkdtempSync(join(tmpdir(), "throng-setup-"));
  tmpDirs.push(base);
  const root = join(base, "root");
  const bin = join(base, "bin");
  const home = join(root, "home", "x");
  mkdirSync(root);
  mkdirSync(bin);
  mkdirSync(home, { recursive: true });
  for (const name of new Set([...SCRIPT_UTILITIES, ...present])) symlinkSync(realBinary(name), join(bin, name));
  for (const name of fake) {
    writeFileSync(join(bin, name), FAKE_GH);
    chmodSync(join(bin, name), 0o755);
  }
  const env: NodeJS.ProcessEnv = { PATH: bin, HOME: home };
  const lines: string[] = [];
  return {
    root,
    bin,
    env,
    lines,
    run: (overrides) =>
      runSetup({ root, env, assetsDir: ASSETS_DIR, isRoot: overrides?.isRoot ?? (() => true), log: (l) => lines.push(l) }),
  };
}

// No flock: throng-creds.sh locks with mkdir, so setup must not demand it.
const ALL_TOOLS = ["git", "bash", "curl", "jq"];

// An executable script at `path`, parents created.
function writeExecutable(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

describe("runSetup", () => {
  it("refuses when not root", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    const result = await sb.run({ isRoot: () => false });
    expect(result.ok).toBe(false);
    expect(sb.lines.join("\n")).toContain("must run as root");
    expect(existsSync(join(sb.root, "usr"))).toBe(false);
    expect(existsSync(join(sb.root, "etc"))).toBe(false);
  });

  it("reports every missing prerequisite and writes nothing", async () => {
    const sb = sandbox(GIT_MANDATORY);
    const result = await sb.run();
    expect(result.ok).toBe(false);
    expect(result.missing).toEqual(["curl", "jq", "gh"]);
    expect(existsSync(join(sb.root, "usr/local/bin"))).toBe(false);
    expect(existsSync(join(sb.root, "etc"))).toBe(false);
  });

  it("warns but succeeds without mise", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    const result = await sb.run();
    expect(result.ok).toBe(true);
    expect(result.warnings.some((w) => w.includes("mise"))).toBe(true);
  });

  it("does not warn when mise is on PATH", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh", "mise"]);
    const result = await sb.run();
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it("installs the helper and shim", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    await sb.run();
    for (const [installed, asset] of [
      ["throng-creds", "throng-creds.sh"],
      ["gh", "gh-shim.sh"],
    ]) {
      const target = join(sb.root, "usr/local/bin", installed);
      expect(statSync(target).mode & 0o777).toBe(0o755);
      expect(readFileSync(target, "utf8")).toBe(readFileSync(join(ASSETS_DIR, asset), "utf8"));
    }
  });

  it("links gh.real to the gh on PATH", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    await sb.run();
    expect(realpathSync(join(sb.root, "usr/local/bin/gh.real"))).toBe(realpathSync(join(sb.bin, "gh")));
  });

  it("moves a real gh at /usr/local/bin/gh to gh.real", async () => {
    const sb = sandbox(ALL_TOOLS);
    const binDir = join(sb.root, "usr/local/bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "gh"), "#!/bin/sh\necho real-gh\n");
    chmodSync(join(binDir, "gh"), 0o755);
    const result = await sb.run();
    expect(result.ok).toBe(true);
    expect(readFileSync(join(binDir, "gh.real"), "utf8")).toContain("real-gh");
    expect(readFileSync(join(binDir, "gh"), "utf8")).toBe(readFileSync(join(ASSETS_DIR, "gh-shim.sh"), "utf8"));
  });

  it("replaces gh.real with a real gh found at /usr/local/bin/gh", async () => {
    // A derived image that installs a newer gh at /usr/local/bin/gh on top of an
    // image already set up: the new gh must become gh.real, not be deleted.
    const sb = sandbox(ALL_TOOLS);
    const binDir = join(sb.root, "usr/local/bin");
    writeExecutable(join(binDir, "gh.real"), "#!/bin/sh\necho old-gh\n");
    writeExecutable(join(binDir, "gh"), "#!/bin/sh\necho new-gh\n");
    const result = await sb.run();
    expect(result.ok).toBe(true);
    expect(readFileSync(join(binDir, "gh.real"), "utf8")).toContain("new-gh");
    expect(readFileSync(join(binDir, "gh"), "utf8")).toBe(SHIM);
  });

  it("is idempotent after moving a real gh to gh.real", async () => {
    const sb = sandbox(ALL_TOOLS);
    const binDir = join(sb.root, "usr/local/bin");
    writeExecutable(join(binDir, "gh"), "#!/bin/sh\necho real-gh\n");
    expect((await sb.run()).ok).toBe(true);
    expect((await sb.run()).ok).toBe(true);
    expect(readFileSync(join(binDir, "gh.real"), "utf8")).toContain("real-gh");
    expect(readFileSync(join(binDir, "gh"), "utf8")).toBe(SHIM);
  });

  it("re-points a symlinked /usr/local/bin/gh at its target", async () => {
    // A relative link, which would dangle if it were renamed to gh.real as is.
    const sb = sandbox(ALL_TOOLS);
    const binDir = join(sb.root, "usr/local/bin");
    const target = join(sb.root, "opt/gh/bin/gh");
    writeExecutable(target, "#!/bin/sh\necho linked-gh\n");
    mkdirSync(binDir, { recursive: true });
    symlinkSync("../../../opt/gh/bin/gh", join(binDir, "gh"));
    const result = await sb.run();
    expect(result.ok).toBe(true);
    expect(realpathSync(join(binDir, "gh.real"))).toBe(realpathSync(target));
    expect(lstatSync(join(binDir, "gh")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(binDir, "gh"), "utf8")).toBe(SHIM);
    expect(readFileSync(target, "utf8")).toContain("linked-gh");
  });

  it("keeps gh.real when /usr/local/bin/gh links to it", async () => {
    // Moving that link would delete gh.real and leave it pointing at itself.
    const sb = sandbox(ALL_TOOLS);
    const binDir = join(sb.root, "usr/local/bin");
    writeExecutable(join(binDir, "gh.real"), "#!/bin/sh\necho real-gh\n");
    symlinkSync("gh.real", join(binDir, "gh"));
    const result = await sb.run();
    expect(result.ok).toBe(true);
    expect(lstatSync(join(binDir, "gh.real")).isFile()).toBe(true);
    expect(readFileSync(join(binDir, "gh.real"), "utf8")).toContain("real-gh");
    expect(readFileSync(join(binDir, "gh"), "utf8")).toBe(SHIM);
  });

  it("replaces a gh.real that is a copy of the shim", async () => {
    // Kept, it would make the smoke check's `gh --version` exec itself forever.
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    const binDir = join(sb.root, "usr/local/bin");
    writeExecutable(join(binDir, "gh.real"), SHIM);
    const result = await sb.run();
    expect(result.ok).toBe(true);
    expect(realpathSync(join(binDir, "gh.real"))).toBe(realpathSync(join(sb.bin, "gh")));
  });

  it("never keeps a gh.real that links to the shim", async () => {
    const sb = sandbox(ALL_TOOLS);
    const binDir = join(sb.root, "usr/local/bin");
    writeExecutable(join(binDir, "gh"), SHIM);
    symlinkSync(join(binDir, "gh"), join(binDir, "gh.real"));
    const result = await sb.run();
    expect(result.ok).toBe(false);
    expect(result.missing).toEqual(["gh"]);
  });

  it("links gh.real by absolute path when PATH has a relative entry", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    sb.env.PATH = relative(process.cwd(), sb.bin);
    const result = await sb.run();
    expect(result.ok).toBe(true);
    const link = readlinkSync(join(sb.root, "usr/local/bin/gh.real"));
    expect(link.startsWith("/")).toBe(true);
    expect(realpathSync(link)).toBe(realpathSync(join(sb.bin, "gh")));
  });

  it("never treats the shim as the real gh", async () => {
    const sb = sandbox(ALL_TOOLS);
    const binDir = join(sb.root, "usr/local/bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "gh"), readFileSync(join(ASSETS_DIR, "gh-shim.sh")));
    chmodSync(join(binDir, "gh"), 0o755);
    sb.env.PATH = `${binDir}:${sb.bin}`;
    const result = await sb.run();
    expect(result.ok).toBe(false);
    expect(result.missing).toContain("gh");
    expect(existsSync(join(binDir, "gh.real"))).toBe(false);
  });

  it("writes git system config", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    await sb.run();
    const get = (key: string) =>
      execFileSync(realBinary("git"), ["config", "--file", join(sb.root, "etc/gitconfig"), "--get-all", key], { encoding: "utf8" })
        .trim()
        .split("\n");
    expect(get("credential.helper")).toEqual(["/usr/local/bin/throng-creds git"]);
    expect(get("credential.useHttpPath")).toEqual(["true"]);
    expect(get('url.https://github.com/.insteadOf')).toEqual(["git@github.com:"]);
  });

  it("leaves throng-creds the only system credential helper", async () => {
    // A base image's own helper would run first and answer with whatever it
    // stored, and a `store` helper writes throng-creds' tokens to disk.
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    mkdirSync(join(sb.root, "etc"));
    writeFileSync(join(sb.root, "etc/gitconfig"), "[credential]\n\thelper = store\n\thelper = cache\n\tuseHttpPath = false\n");
    expect((await sb.run()).ok).toBe(true);
    expect((await sb.run()).ok).toBe(true);
    const get = (key: string) =>
      execFileSync(realBinary("git"), ["config", "--file", join(sb.root, "etc/gitconfig"), "--get-all", key], { encoding: "utf8" })
        .trim()
        .split("\n");
    expect(get("credential.helper")).toEqual(["/usr/local/bin/throng-creds git"]);
    expect(get("credential.useHttpPath")).toEqual(["true"]);
  });

  it("keeps a different existing value of the insteadOf key", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    mkdirSync(join(sb.root, "etc"));
    writeFileSync(join(sb.root, "etc/gitconfig"), '[url "https://github.com/"]\n\tinsteadOf = ssh://git@github.com/\n');
    expect((await sb.run()).ok).toBe(true);
    expect((await sb.run()).ok).toBe(true);
    const values = execFileSync(
      realBinary("git"),
      ["config", "--file", join(sb.root, "etc/gitconfig"), "--get-all", "url.https://github.com/.insteadOf"],
      { encoding: "utf8" },
    )
      .trim()
      .split("\n");
    expect(values).toEqual(["ssh://git@github.com/", "git@github.com:"]);
  });

  it("writes the login-shell profile", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    await sb.run();
    expect(readFileSync(join(sb.root, "etc/profile.d/throng.sh"), "utf8")).toBe("export GIT_TERMINAL_PROMPT=0\n");
  });

  it("is idempotent", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    expect((await sb.run()).ok).toBe(true);
    expect((await sb.run()).ok).toBe(true);
    const config = readFileSync(join(sb.root, "etc/gitconfig"), "utf8");
    expect(config.match(/helper = /g)).toHaveLength(1);
    expect(config.match(/useHttpPath = /g)).toHaveLength(1);
    expect(config.match(/insteadOf = /g)).toHaveLength(1);
    expect(readFileSync(join(sb.root, "usr/local/bin/gh"), "utf8")).toBe(readFileSync(join(ASSETS_DIR, "gh-shim.sh"), "utf8"));
  });

  it("removes $HOME/.throng after the smoke check", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    await sb.run();
    expect(existsSync(join(sb.root, "home/x/.throng"))).toBe(false);
  });

  it("leaves an existing $HOME/.throng/config.json alone", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    const dir = join(sb.root, "home/x/.throng");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), "{}");
    await sb.run();
    expect(readFileSync(join(dir, "config.json"), "utf8")).toBe("{}");
    expect(existsSync(join(dir, "cache"))).toBe(false);
  });

  it("fails when the smoke check fails", async () => {
    const sb = sandbox(ALL_TOOLS, ["gh"]);
    writeFileSync(join(sb.bin, "gh"), "#!/bin/sh\nexit 3\n");
    const result = await sb.run();
    expect(result.ok).toBe(false);
    expect(sb.lines.join("\n")).toContain("gh --version");
  });
});
