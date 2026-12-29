import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AuthScheme } from "@throng/agent-core";

/**
 * The credential modes the Codex engine accepts. ChatGPT-subscription auth uses
 * an on-disk `auth.json` rather than an environment variable, so it has no place
 * in this table; `api_key` is the only mode.
 */
export const CODEX_AUTH_SCHEMES: readonly AuthScheme[] = [
  { type: "api_key", env: "OPENAI_API_KEY" },
];

/**
 * A credential the Codex CLI honours but the manifest does not accept as input,
 * so it is cleared without ever becoming a fallback source. It sits above the
 * injected key in a2a-codex's `fallbackApiKey` precedence (see
 * `assertNoCodexCredentialOnDisk`), so an ambient value would silently win.
 */
export const CODEX_AUTH_ALSO_SCRUB: readonly string[] = ["CODEX_API_KEY"];

/**
 * A `config.toml` that parks the login in the OS credential store. Copied from
 * a2a-codex's `fallbackApiKey` so the guard and the wrapper agree on exactly
 * what counts: any other store name leaves the login in `auth.json`, which the
 * `existsSync` check covers.
 */
const KEYRING_STORE = /^[ \t]*cli_auth_credentials_store[ \t]*=[ \t]*["'](keyring|auto)["']/m;

/** Default codexHome: `CODEX_HOME` when non-blank after trim, else
 *  `join(homedir(), ".codex")` — the same rule a2a-codex's `codexHome()`
 *  applies, so the guard looks exactly where the CLI will. */
const defaultCodexHome = (): string =>
  process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");

/**
 * Guards against a Codex login on disk outranking the credential we just
 * injected. a2a-codex's `fallbackApiKey` hands `OPENAI_API_KEY` to the SDK only
 * when nothing else is configured: `CODEX_API_KEY` wins (scrubbed by
 * `applyAuth` via `CODEX_AUTH_ALSO_SCRUB`), and so does a saved login — either
 * `$CODEX_HOME/auth.json`, or the OS keyring when `config.toml` sets
 * `cli_auth_credentials_store` to `keyring` or `auto`. Neither of those is an
 * environment variable, so no scrub can reach them, and either one quietly
 * rebills the run to an account nobody chose.
 *
 * It refuses rather than warns: the whole point of the manifest naming a
 * credential is that it is the one billed, and a warning nobody reads until
 * the invoice arrives does not deliver that.
 *
 * Both files are optional, so an absent one is fine; `config.toml` is matched
 * with the wrapper's own regex rather than parsed, so an unreadable or
 * malformed one is fine too — a missed check costs less than refusing to boot
 * over a file Codex itself tolerates. The keyring case is deliberately
 * over-eager in the other direction: whether the store actually holds a login
 * cannot be determined from here, and nothing in a Throng sandbox should be
 * writing that setting at all.
 */
export function assertNoCodexCredentialOnDisk(codexHome: string = defaultCodexHome()): void {
  const authPath = join(codexHome, "auth.json");
  if (existsSync(authPath)) {
    throw new Error(
      `${authPath} holds a saved Codex login, which Codex uses in preference to the credential Throng injects. Remove it.`,
    );
  }

  const configPath = join(codexHome, "config.toml");
  let toml: string;
  try {
    toml = readFileSync(configPath, "utf-8");
  } catch {
    return;
  }
  if (KEYRING_STORE.test(toml)) {
    throw new Error(
      `${configPath} sets cli_auth_credentials_store to a keyring store, so Codex may hold a saved login outside this process that it would use in preference to the credential Throng injects. Remove it.`,
    );
  }
}
