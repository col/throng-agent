import type { Env } from "../env.js";
import type { AdapterRegistry, AgentResult, EngineAdapter } from "../engine/adapter.js";
import { log } from "../log.js";
import { splitAgentBlock, type SplitResult } from "./agent-block.js";
import type {
  AttachmentSpec,
  BaseManifest,
  CredentialsConfig,
  FieldError,
  Manifest,
  McpHttpServer,
  PrepareValidateResult,
  RepoSpec,
  ValidateResult,
  WorkspaceManifest,
} from "./types.js";

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const blankToNil = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v : null;

const nonEmptyString = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? null : "must be a non-empty string";

export function validate(
  input: unknown,
  registry: AdapterRegistry,
  env: Env = process.env,
): ValidateResult {
  if (!isObject(input)) {
    return { ok: false, errors: [{ field: "manifest", reason: "must be a JSON object" }] };
  }
  const errors: FieldError[] = [];

  validateWorkspace(input, errors);

  // Routing: core reads exactly one reserved sub-field, agent.platform, to pick
  // the adapter. The rest of `agent` is then split into the keys every engine
  // shares (which core validates) and the selected adapter's own payload.
  let adapter: EngineAdapter<any, any> | undefined;
  let split: SplitResult | undefined;
  if (!("agent" in input)) {
    errors.push({ field: "agent", reason: "is required" });
  } else if (!isObject(input.agent)) {
    errors.push({ field: "agent", reason: "must be an object" });
  } else {
    const platform = input.agent.platform;
    if (typeof platform !== "string" || !(platform in registry)) {
      errors.push({
        field: "agent.platform",
        reason: `must be one of ${Object.keys(registry).join(", ")}`,
      });
    } else {
      adapter = registry[platform];
      // Every registered platform, so a section naming another engine can be
      // rejected by name rather than silently ignored.
      split = splitAgentBlock(input.agent, platform, Object.keys(registry));
    }
  }

  // Delegate the engine's own part of the block to the selected adapter (only
  // when one was resolved — otherwise the routing errors above already explain
  // the 400). A block core could not split is not handed over at all: the
  // adapter would be judging keys that may not be its own, and its errors would
  // pile onto a 400 that already names the real mistake.
  let agentResult: AgentResult<any> | undefined;
  if (adapter && split) {
    if (split.ok) {
      agentResult = adapter.validateAgent(split.input, env);
      if (!agentResult.ok) errors.push(...agentResult.errors);
    } else {
      errors.push(...split.errors);
    }
  }

  validateUserIdentity(input.user_identity, errors);
  validateMcpServers(input.mcp_servers, input.credentials, errors);

  if (errors.length > 0) return { ok: false, errors };

  // Cross-field rules run only after all per-field checks pass.
  const repos = input.repos as Array<Record<string, unknown>>;
  const cross = crossFieldRepoErrors(repos);
  if (cross.length > 0) return { ok: false, errors: cross };

  // adapter + agentResult are defined and ok here (errors would have returned
  // above). Guard the invariant explicitly rather than assume it.
  if (!adapter || !agentResult || !agentResult.ok) {
    return { ok: false, errors: [{ field: "agent", reason: "could not be resolved" }] };
  }
  const platform = (input.agent as Record<string, unknown>).platform as string;
  return { ok: true, manifest: buildManifest(input, repos, platform, agentResult.agent, env), adapter };
}

/**
 * The `/api/prepare` manifest: a workspace and nothing else.
 *
 * Shares every per-field and cross-field rule with `validate` above, so the
 * snapshot build and the task boot that restores from it cannot disagree about
 * what a repo list means.
 */
export function validatePrepare(input: unknown, env: Env = process.env): PrepareValidateResult {
  if (!isObject(input)) {
    return { ok: false, errors: [{ field: "manifest", reason: "must be a JSON object" }] };
  }
  const errors: FieldError[] = [];

  validateWorkspace(input, errors);

  // Rejected, not ignored. A snapshot is shared by every task in the project and
  // is stored by E2B, so nothing task-specific and no LLM credential may be baked
  // into one. The control plane guarantees that by construction —
  // prepare_payload/2 never references these fields — so a manifest that carries
  // one is an initialise manifest sent to the wrong route, and a 400 says that
  // where silently ignoring it would build a snapshot the caller misunderstands.
  //
  // Presence, not truthiness: an explicit null is the same mistake.
  if ("agent" in input) {
    errors.push({
      field: "agent",
      reason:
        "must not be sent to /api/prepare: a snapshot is shared by every task in the project and carries no agent configuration or credential",
    });
  }
  if ("user_identity" in input) {
    errors.push({
      field: "user_identity",
      reason:
        "must not be sent to /api/prepare: the commit identity is injected per task by /api/initialise",
    });
  }
  // Rejected, not ignored: an entry's headers carry a live bearer credential,
  // and a snapshot's disk becomes an image shared by every task in the project.
  if ("mcp_servers" in input) {
    errors.push({
      field: "mcp_servers",
      reason:
        "must not be sent to /api/prepare: a snapshot is shared by every task in the project and carries no MCP credential",
    });
  }

  rejectCredentialBearingRepoUrls(input.repos, errors);

  if (errors.length > 0) return { ok: false, errors };

  const repos = input.repos as Array<Record<string, unknown>>;
  const cross = crossFieldRepoErrors(repos);
  if (cross.length > 0) return { ok: false, errors: cross };

  return { ok: true, manifest: buildWorkspaceManifest(input, repos, env) };
}

/**
 * Prepare-only, and deliberately not a rule `validate` shares.
 *
 * `https://x-access-token:ghs_…@github.com/…` is legal input on
 * `/api/initialise` on purpose: this repo's own fixtures use that form,
 * `redactTokens` exists to keep it out of logs and error messages, and
 * `validateRepos`' `repos[].token` comment records the standing policy of not
 * sending new 400s to an unchanged control plane.
 *
 * The asymmetry is the point. On a task sandbox a credential in the URL is a
 * logging concern, and the sandbox dies with the task. On a snapshot it is a
 * persistence hole: `git clone` writes the URL verbatim into
 * `<dest>/.git/config` as `remote.origin.url`, that file lives under
 * `workspaceRoot` and is captured by the filesystem image every task in the
 * project boots from, and `deleteCredentialConfig` — which only ever touches
 * `$HOME/.throng` — cannot reach it. `syncOrClone`'s remove-and-reclone branch
 * does not help either: the fresh clone writes the same URL back.
 *
 * Checked here rather than through a flag threaded into the shared
 * `validateRepos`, because it is a prepare policy and belongs beside the other
 * two prepare-only rejections, not inside a function both routes call.
 */
function rejectCredentialBearingRepoUrls(value: unknown, errors: FieldError[]): void {
  // A non-array is not this rule's problem: validateWorkspace has already
  // reported it, and the 400 explains the shape before it explains the contents.
  if (!Array.isArray(value)) return;
  value.forEach((repo, i) => {
    const url = isObject(repo) ? repo.url : undefined;
    // Userinfo is everything before an `@` in the authority, so the character
    // class stops at `/` to avoid matching an `@` in a later path segment.
    if (typeof url === "string" && /^https:\/\/[^/@]*@/.test(url)) {
      errors.push({
        field: `repos[${i}].url`,
        reason:
          "must not embed credentials (user:pass@): git stores the URL verbatim in .git/config, which a snapshot keeps and the credential wipe cannot reach",
      });
    }
  });
}

/** Every per-field rule both routes share. */
function validateWorkspace(input: Record<string, unknown>, errors: FieldError[]): void {
  validateRepos(input.repos, errors);

  if ("github_token" in input && typeof input.github_token !== "string") {
    errors.push({ field: "github_token", reason: "must be a string" });
  }

  validateCredentials(input.credentials, errors);

  if ("setup_commands" in input) {
    const list = input.setup_commands;
    if (!Array.isArray(list)) {
      errors.push({ field: "setup_commands", reason: "must be a list of strings" });
    } else if (!list.every((c) => typeof c === "string" && c.trim() !== "")) {
      errors.push({ field: "setup_commands", reason: "each entry must be a non-empty string" });
    }
  }

  if ("attachments" in input) {
    const list = input.attachments;
    if (!Array.isArray(list)) {
      errors.push({ field: "attachments", reason: "must be a list" });
    } else {
      list.forEach((a, i) => {
        if (
          !isObject(a) ||
          typeof a.filename !== "string" ||
          typeof a.content_type !== "string" ||
          typeof a.url !== "string"
        ) {
          errors.push({ field: `attachments[${i}]`, reason: "must be {filename, content_type, url}" });
        }
      });
    }
  }

  validateEnvMap("env", input.env, errors);
  validateEnvMap("secrets", input.secrets, errors);

  // A key in both is ambiguous about which value wins, and only `secrets` is
  // redacted, so the 400 names the secrets side. The control plane enforces the
  // same rule; this is the sandbox's own guard.
  if (isObject(input.env) && isObject(input.secrets)) {
    for (const key of Object.keys(input.secrets)) {
      if (Object.hasOwn(input.env, key)) errors.push({ field: `secrets.${key}`, reason: "also set in env" });
    }
  }
}

/** A POSIX environment variable name. */
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The optional `env` / `secrets` maps; absent means none. Errors name the key
 * and never the value: for `secrets` the value is the credential, and a 400
 * body is logged and shown to whoever reads the control plane's response.
 */
export function validateEnvMap(
  field: "env" | "secrets",
  value: unknown,
  errors: FieldError[],
): void {
  if (value === undefined) return;
  if (!isObject(value)) {
    errors.push({ field, reason: "must be an object of string values" });
    return;
  }
  for (const [key, v] of Object.entries(value)) {
    if (!ENV_KEY.test(key)) {
      errors.push({ field: `${field}.${key}`, reason: "is not a valid environment variable name" });
    } else if (typeof v !== "string") {
      errors.push({ field: `${field}.${key}`, reason: "must be a string" });
    }
  }
}

/** Rules that need every repo at once; run only after the per-field ones pass. */
function crossFieldRepoErrors(repos: Array<Record<string, unknown>>): FieldError[] {
  const errors: FieldError[] = [];
  // Skipped for an empty list only, not relaxed. A task may legitimately start
  // from a bare workspace — an agent asked to create the project picks the
  // layout itself — and `primary` exists to name the directory the agent runs
  // in, which with no repos is the workspace root instead (see
  // resolveWorkingDirectory). One repo is still required to mark itself
  // primary: the rule is about naming that directory, not about breaking a tie
  // between several candidates.
  if (repos.length > 0) {
    const primaries = repos.filter((r) => r.primary === true).length;
    if (primaries !== 1) {
      errors.push({
        field: "repos[].primary",
        reason: `exactly one repo must be marked primary: true (got ${primaries})`,
      });
    }
  }
  const dests = repos.map((r) => r.dest);
  if (new Set(dests).size !== dests.length) {
    errors.push({ field: "repos[].dest", reason: "dest values must be unique across repos" });
  }
  return errors;
}

function validateRepos(value: unknown, errors: FieldError[]): void {
  if (value === undefined) {
    errors.push({ field: "repos", reason: "is required" });
    return;
  }
  if (!Array.isArray(value)) {
    errors.push({ field: "repos", reason: "must be a list" });
    return;
  }
  value.forEach((repo, i) => {
    if (!isObject(repo)) {
      errors.push({ field: `repos[${i}]`, reason: "must be an object" });
      return;
    }
    const url = repo.url;
    if (typeof url !== "string" || !url.startsWith("https://")) {
      errors.push({ field: `repos[${i}].url`, reason: "must start with https://" });
    }
    if (nonEmptyString(repo.ref)) errors.push({ field: `repos[${i}].ref`, reason: "must be a non-empty string" });
    const dest = repo.dest;
    if (typeof dest !== "string" || dest.trim() === "") {
      errors.push({ field: `repos[${i}].dest`, reason: "must be a non-empty relative path string" });
    } else if (dest.startsWith("/")) {
      errors.push({ field: `repos[${i}].dest`, reason: "must be a relative path (absolute paths are rejected)" });
    } else if (dest.split("/").includes("..")) {
      errors.push({ field: `repos[${i}].dest`, reason: "must not contain '..' path segments" });
    } else if (dest.split("/").every((s) => s === "" || s === ".")) {
      // "." and "./" pass every check above — non-empty, not absolute, no ".."
      // segments — but `join(workspaceRoot, ".")` collapses to the workspace root
      // itself, and syncOrClone deletes a destination that is not already a work
      // tree for the same remote. So this one input turns into `rm -rf` of the
      // whole workspace, taking with it every repo cloned earlier in the same
      // loop. It is rejected rather than special-cased downstream because the
      // dest rules are the only place that owns what a destination may name.
      //
      // Not a behaviour regression: before syncOrClone existed this was a hard
      // `git clone` failure ("destination path already exists"), so no working
      // caller can be sending it.
      errors.push({
        field: `repos[${i}].dest`,
        reason: "must name a subdirectory of the workspace, not the workspace itself",
      });
    }
    if (typeof repo.primary !== "boolean") {
      errors.push({ field: `repos[${i}].primary`, reason: "must be a boolean" });
    }
    // Retired by the pull model: throng-creds scopes per repo through
    // credential.useHttpPath, so a static per-repo token is a second, weaker
    // mechanism for something the helper already does properly. Still ACCEPTED
    // so an unchanged control plane does not start receiving 400s.
    if ("token" in repo) {
      log.warn("repos[].token is ignored; credentials are fetched per operation", { repo: i });
    }
  });
}

/**
 * The optional `user_identity` block. Both fields are optional and the block
 * itself may be omitted entirely — a manifest that sends neither behaves exactly
 * as it did before the block existed. `undefined` means "not sent"; a wrong type
 * is a 400 rather than something silently coerced, matching `github_token`.
 */
function validateUserIdentity(value: unknown, errors: FieldError[]): void {
  if (value === undefined) return;
  if (!isObject(value)) {
    errors.push({ field: "user_identity", reason: "must be an object" });
    return;
  }
  for (const key of ["name", "email"] as const) {
    if (key in value && typeof value[key] !== "string") {
      errors.push({ field: `user_identity.${key}`, reason: "must be a string" });
    }
  }
}

/**
 * The optional `mcp_servers` block; absent defaults to no servers. Only
 * `type: "http"` is accepted — a `stdio` entry would turn a manifest field
 * into a command this process spawns. `credentials` is the raw top-level
 * block, needed by the proxy rule: a `credentials_url` is only usable with it.
 */
function validateMcpServers(value: unknown, credentials: unknown, errors: FieldError[]): void {
  if (value === undefined) return;
  if (!isObject(value)) {
    errors.push({ field: "mcp_servers", reason: "must be an object" });
    return;
  }
  for (const [name, server] of Object.entries(value)) {
    if (!isObject(server)) {
      errors.push({ field: `mcp_servers.${name}`, reason: "must be an object" });
      continue;
    }
    if (server.type !== "http") {
      errors.push({ field: `mcp_servers.${name}.type`, reason: 'must be "http"' });
    }
    const urlReason = nonEmptyString(server.url);
    if (urlReason) {
      errors.push({ field: `mcp_servers.${name}.url`, reason: urlReason });
    } else if (!isHttpsUrlWithHost(server.url as string)) {
      // headers carries a live bearer token, so plaintext is never acceptable.
      errors.push({ field: `mcp_servers.${name}.url`, reason: "must start with https:// and name a host" });
    }
    if ("headers" in server) {
      if (!isObject(server.headers)) {
        errors.push({ field: `mcp_servers.${name}.headers`, reason: "must be an object" });
      } else {
        // Checked here so a malformed credential is a 400 at boot, not a 401
        // at the first tool call.
        for (const [header, v] of Object.entries(server.headers)) {
          if (typeof v !== "string") {
            errors.push({
              field: `mcp_servers.${name}.headers.${header}`,
              reason: "must be a string",
            });
          }
        }
      }
    }
    if ("proxy" in server) validateProxy(name, server, isObject(credentials), errors);
  }
}

/** True for an `https://` URL that names a host. */
function isHttpsUrlWithHost(value: string): boolean {
  return value.startsWith("https://") && value !== "https://";
}

/**
 * A proxied entry is only useful if the proxy can obtain a credential: either
 * from `credentials_url` (authenticated by the top-level `credentials` block)
 * or from inline `headers`. Checked at boot so a dead entry is a 400, not a 401
 * at the first tool call.
 */
function validateProxy(
  name: string,
  server: Record<string, unknown>,
  hasCredentialsBlock: boolean,
  errors: FieldError[],
): void {
  const field = `mcp_servers.${name}.proxy`;
  const proxy = server.proxy;
  if (!isObject(proxy)) {
    errors.push({ field, reason: "must be an object" });
    return;
  }

  const idReason = nonEmptyString(proxy.server_id);
  if (idReason) errors.push({ field: `${field}.server_id`, reason: idReason });

  let credentialsUrlOk = false;
  if (proxy.credentials_url !== undefined) {
    const urlReason = nonEmptyString(proxy.credentials_url);
    if (urlReason) {
      errors.push({ field: `${field}.credentials_url`, reason: urlReason });
    } else if (!isHttpsUrlWithHost(proxy.credentials_url as string)) {
      errors.push({
        field: `${field}.credentials_url`,
        reason: "must start with https:// and name a host",
      });
    } else {
      credentialsUrlOk = true;
    }
  }

  const hasHeaders = isObject(server.headers) && Object.keys(server.headers).length > 0;
  const hasCredentialsUrl = credentialsUrlOk && hasCredentialsBlock;
  // A malformed credentials_url already has its own error; don't pile on.
  if (proxy.credentials_url === undefined || credentialsUrlOk) {
    if (!hasCredentialsUrl && !hasHeaders) {
      errors.push({ field, reason: "needs credentials_url with a credentials block, or headers" });
    }
  }
}

/** Normalises `mcp_servers` after validation, narrowing `headers` to string values. */
function buildMcpServers(value: unknown): Record<string, McpHttpServer> {
  if (!isObject(value)) return {};

  return Object.fromEntries(
    Object.entries(value).map(([name, server]) => {
      const s = server as Record<string, unknown>;
      const headers = isObject(s.headers)
        ? (Object.fromEntries(
            Object.entries(s.headers).filter(([, v]) => typeof v === "string"),
          ) as Record<string, string>)
        : undefined;

      const proxy = isObject(s.proxy)
        ? {
            server_id: s.proxy.server_id as string,
            ...(typeof s.proxy.credentials_url === "string"
              ? { credentials_url: s.proxy.credentials_url }
              : {}),
          }
        : undefined;

      return [
        name,
        {
          type: "http" as const,
          url: s.url as string,
          ...(headers ? { headers } : {}),
          ...(proxy ? { proxy } : {}),
        },
      ];
    }),
  );
}

/**
 * The optional `credentials` block. Omitted entirely in standalone mode, where a
 * literal `github_token` is used instead. Both fields are required when the
 * block is present — a half-configured helper would fail at the first clone
 * rather than at initialise, which is much harder to diagnose.
 */
function validateCredentials(value: unknown, errors: FieldError[]): void {
  if (value === undefined) return;
  if (!isObject(value)) {
    errors.push({ field: "credentials", reason: "must be an object" });
    return;
  }
  const url = value.url;
  if (typeof url !== "string" || url.trim() === "") {
    errors.push({ field: "credentials.url", reason: "must be a non-empty string" });
  } else if (!url.startsWith("https://")) {
    // Same requirement as repos[].url: this endpoint hands back live GitHub
    // and control-plane tokens, so it is never appropriate to send in the clear.
    errors.push({ field: "credentials.url", reason: "must start with https://" });
  } else if (url.endsWith("/")) {
    // throng-creds POSTs to this URL verbatim, so a trailing slash is sent as
    // given: ".../credentials/github/" is a different route from
    // ".../credentials/github" to most routers, and they 404 it rather than
    // reject it outright — the helper would then report a confusing runtime
    // error at the first clone. Rejecting here, where the operator gets a
    // precise field error, is cheaper than normalising and hoping the result
    // still matches what the control plane serves.
    errors.push({ field: "credentials.url", reason: "must not end with a trailing slash" });
  }
  const tokenReason = nonEmptyString(value.token);
  if (tokenReason) errors.push({ field: "credentials.token", reason: tokenReason });
}

function buildWorkspaceManifest(
  input: Record<string, unknown>,
  repos: Array<Record<string, unknown>>,
  env: Env,
): WorkspaceManifest {
  const specs: RepoSpec[] = repos.map((r) => ({
    url: r.url as string,
    ref: r.ref as string,
    dest: r.dest as string,
    primary: r.primary as boolean,
  }));
  const creds = isObject(input.credentials) ? input.credentials : null;
  const credentials: CredentialsConfig | null = creds
    ? { url: creds.url as string, token: creds.token as string }
    : null;
  return {
    repos: specs,
    credentials,
    github_token: blankToNil(input.github_token) ?? blankToNil(env.GITHUB_TOKEN),
    setup_commands: (input.setup_commands as string[] | undefined) ?? [],
    attachments: Array.isArray(input.attachments)
      ? (input.attachments as AttachmentSpec[]).map((a) => ({
          filename: a.filename,
          content_type: a.content_type,
          url: a.url,
        }))
      : [],
    // Already validated as string maps, so a copy is all that is left to do.
    env: { ...(input.env as Record<string, string> | undefined) },
    secrets: { ...(input.secrets as Record<string, string> | undefined) },
  };
}

function buildManifest(
  input: Record<string, unknown>,
  repos: Array<Record<string, unknown>>,
  platform: string,
  agent: unknown,
  env: Env,
): Manifest {
  // A blank name/email is treated as absent, the same way a blank token is: git
  // rejects an empty ident, so passing one through would only fail later.
  const identity = isObject(input.user_identity) ? input.user_identity : {};
  const base: BaseManifest = {
    ...buildWorkspaceManifest(input, repos, env),
    user_identity: { name: blankToNil(identity.name), email: blankToNil(identity.email) },
    mcp_servers: buildMcpServers(input.mcp_servers),
  };
  return { ...base, platform, agent };
}
