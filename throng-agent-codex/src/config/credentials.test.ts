import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertNoCodexCredentialOnDisk,
  CODEX_AUTH_ALSO_SCRUB,
  CODEX_AUTH_SCHEMES,
} from "./credentials.js";

// assertNoCodexCredentialOnDisk resolves its default codex home through
// node:os's homedir(). Mocking homedir() to track process.env.HOME makes the
// redirection below independent of which pool vitest runs in: under today's
// default (`forks`) a worker is a child process, so assigning process.env.HOME
// reaches the native environment and homedir() would follow it anyway — but
// under `pool: "threads"` a worker's process.env is a JS-side copy that native
// calls never observe, and the default-home tests would read the developer's
// real ~/.codex and pass for the wrong reason. The mock is what keeps that
// choice from mattering.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => process.env.HOME as string };
});

const tmp = () => mkdtempSync(join(tmpdir(), "codex-cred-"));

/** Writes `name` into a fresh temp codex home and returns that home's path. */
const codexHomeWith = (name: string, contents: string) => {
  const dir = tmp();
  writeFileSync(join(dir, name), contents);
  return dir;
};

describe("CODEX_AUTH_SCHEMES", () => {
  it("does not accept CODEX_API_KEY as a source", () => {
    // The Codex CLI honours it, so it is scrubbed — but Throng never lets a
    // manifest or the ambient environment select it as the billing credential.
    expect(CODEX_AUTH_SCHEMES.map((s) => s.env)).not.toContain("CODEX_API_KEY");
    expect(CODEX_AUTH_ALSO_SCRUB).toContain("CODEX_API_KEY");
  });
});

describe("assertNoCodexCredentialOnDisk", () => {
  it("passes when the directory does not exist", () => {
    expect(() => assertNoCodexCredentialOnDisk(join(tmp(), "absent"))).not.toThrow();
  });

  it("throws naming auth.json when it exists", () => {
    const dir = codexHomeWith("auth.json", JSON.stringify({ tokens: { access_token: "tok-oops" } }));
    let message = "";
    try {
      assertNoCodexCredentialOnDisk(dir);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain(join(dir, "auth.json"));
    // The guard never opens the file, so a saved token cannot reach a log.
    expect(message).not.toContain("tok-oops");
  });

  it.each(["keyring", "auto"])("throws when config.toml selects the %s store", (store) => {
    const dir = codexHomeWith(
      "config.toml",
      `model = "gpt-5-codex"\ncli_auth_credentials_store = "${store}"\n`,
    );
    let message = "";
    try {
      assertNoCodexCredentialOnDisk(dir);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain(join(dir, "config.toml"));
    expect(message).toContain("cli_auth_credentials_store");
  });

  it("passes when config.toml selects the file store", () => {
    const dir = codexHomeWith("config.toml", 'cli_auth_credentials_store = "file"\n');
    expect(() => assertNoCodexCredentialOnDisk(dir)).not.toThrow();
  });

  it("passes when config.toml has no such key", () => {
    const dir = codexHomeWith("config.toml", 'model = "gpt-5-codex"\n');
    expect(() => assertNoCodexCredentialOnDisk(dir)).not.toThrow();
  });

  describe("default codex home", () => {
    let savedHome: string | undefined;
    let savedCodexHome: string | undefined;
    beforeEach(() => {
      savedHome = process.env.HOME;
      savedCodexHome = process.env.CODEX_HOME;
    });
    afterEach(() => {
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
      if (savedCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = savedCodexHome;
    });

    it("treats a blank CODEX_HOME as unset, falling back to ~/.codex", () => {
      // a2a-codex's own codexHome() is `env.CODEX_HOME?.trim() || join(homedir(), ".codex")`,
      // so a whitespace-only value sends it to ~/.codex — and the guard must
      // look where the CLI will actually look.
      const home = tmp();
      mkdirSync(join(home, ".codex"));
      writeFileSync(join(home, ".codex", "auth.json"), "{}");
      process.env.HOME = home;
      process.env.CODEX_HOME = "  ";
      expect(() => assertNoCodexCredentialOnDisk()).toThrow(join(home, ".codex", "auth.json"));
    });

    it("uses a non-blank CODEX_HOME, trimmed", () => {
      const dir = codexHomeWith("auth.json", "{}");
      process.env.HOME = tmp(); // empty: no ~/.codex to find
      process.env.CODEX_HOME = ` ${dir} `;
      expect(() => assertNoCodexCredentialOnDisk()).toThrow(join(dir, "auth.json"));
    });

    it("passes when the default home holds no codex login", () => {
      process.env.HOME = tmp();
      delete process.env.CODEX_HOME;
      expect(() => assertNoCodexCredentialOnDisk()).not.toThrow();
    });
  });
});
