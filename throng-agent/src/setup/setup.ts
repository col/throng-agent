import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, copyFile, chmod, lstat, mkdir, open, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";

export interface SetupOptions {
  /** Filesystem prefix, default "/". Tests use a temp dir. */
  root?: string;
  /** PATH and HOME are read from here. Default process.env. */
  env?: NodeJS.ProcessEnv;
  /** Directory containing throng-creds.sh and gh-shim.sh. */
  assetsDir: string;
  /** Default: process.getuid?.() === 0. */
  isRoot?: () => boolean;
  /** Default console.log. */
  log?: (line: string) => void;
}

export interface SetupResult {
  ok: boolean;
  missing: string[];
  warnings: string[];
}

// The first line of gh-shim.sh that is not the shebang. It is how setup tells its
// own shim from a real gh, so a re-run never installs the shim as its own
// gh.real — which would make the shim exec itself forever.
const SHIM_MARKER = "# gh shim — installed at /usr/local/bin/gh";

// Absolute, and the same on every machine: they are baked into git's config and
// the profile, so they cannot be relative to `root`. (`root` only exists so the
// tests can install somewhere harmless.)
const CREDS_PATH = "/usr/local/bin/throng-creds";
// What git and the two installed scripts run. Not flock: throng-creds.sh locks
// with mkdir precisely so it needs no util-linux (macOS, where the tests run,
// has no flock), so demanding it would refuse good base images for nothing.
const REQUIRED_TOOLS = ["git", "bash", "curl", "jq"];

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

// Scans PATH rather than shelling out to `which`: `which` is itself a package on
// some minimal images, and setup must work on the ones that lack it. Yields every
// match in PATH order, because the caller may need to skip some (the gh shim).
//
// Yields absolute paths. A relative PATH entry is resolved against the current
// directory, as the shell would, and must be resolved here: gh.real is a symlink
// to one of these, and a relative target would be read relative to
// /usr/local/bin and dangle.
async function* findOnPath(name: string, pathVar: string | undefined): AsyncGenerator<string> {
  for (const dir of (pathVar ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = resolve(dir, name);
    if (await isExecutableFile(candidate)) yield candidate;
  }
}

// Reads only the head of the file: gh is a ~50 MB binary and the marker is on the
// second line of a small script.
async function isShim(path: string): Promise<boolean> {
  try {
    const handle = await open(path, "r");
    try {
      const buf = Buffer.alloc(512);
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      return buf.subarray(0, bytesRead).toString("utf8").includes(SHIM_MARKER);
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

interface Run {
  code: number | null;
  output: string;
}

// stdin is /dev/null, as in the Dockerfile's `throng-creds git store </dev/null`:
// a helper that reads stdin must see EOF, not inherit whatever called setup.
function run(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", (err) => resolve({ code: null, output: err.message }));
    child.on("close", (code) => resolve({ code, output: output.trim() }));
  });
}

// Whether two paths resolve to the same file, through any symlinks.
async function sameFile(a: string, b: string): Promise<boolean> {
  try {
    const [sa, sb] = await Promise.all([stat(a), stat(b)]);
    return sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return false;
  }
}

type GhSource =
  | { kind: "existing-real" }
  | { kind: "move"; from: string }
  | { kind: "link"; to: string };

// Where gh.real will come from, in order of preference:
//   1. a real gh at /usr/local/bin/gh, which the shim is about to replace. It
//      wins over an existing gh.real: on a first run there is none, and on a
//      machine already set up a non-shim gh there can only have been put there
//      since — say a derived image installing a newer gh over a set-up base. The
//      shim is about to be copied over that path, so anything but moving it to
//      gh.real would silently delete the newer gh and keep the old one;
//   2. an executable gh.real already installed, which is what a re-run finds
//      (step 1 then sees the shim and skips it, so re-runs converge);
//   3. the first gh on PATH that is not the shim.
// The shim is never accepted as gh.real at any step, whether a copy of it or a
// symlink to it (isShim reads through links): the shim execs gh.real, so it
// would exec itself forever — starting with the smoke check's `gh --version`,
// which would hang the image build.
// Never installs gh itself — that is the user's package manager's job.
async function resolveGh(root: string, pathVar: string | undefined): Promise<GhSource | undefined> {
  const ghReal = join(root, "usr/local/bin/gh.real");
  const ghAtShimPath = join(root, "usr/local/bin/gh");
  // Step 1 is skipped when /usr/local/bin/gh is gh.real under another name (a
  // symlink or hard link to it, from an image that put both names on one
  // binary): "moving" that would delete gh.real and link it to itself. Step 2
  // then keeps gh.real, and the link is replaced by the shim.
  if ((await isExecutableFile(ghAtShimPath)) && !(await isShim(ghAtShimPath)) && !(await sameFile(ghAtShimPath, ghReal))) {
    return { kind: "move", from: ghAtShimPath };
  }
  if ((await isExecutableFile(ghReal)) && !(await isShim(ghReal))) return { kind: "existing-real" };
  for await (const candidate of findOnPath("gh", pathVar)) {
    if (!(await isShim(candidate))) return { kind: "link", to: candidate };
  }
  return undefined;
}

export async function runSetup(opts: SetupOptions): Promise<SetupResult> {
  const root = opts.root ?? "/";
  const env = opts.env ?? process.env;
  const isRoot = opts.isRoot ?? (() => process.getuid?.() === 0);
  const log = opts.log ?? ((line: string) => console.log(line));
  const warnings: string[] = [];

  // Root first, then prerequisites, and nothing is written until both pass: a
  // half-applied setup (a shim with no gh.real behind it) is worse than none,
  // because every `gh` on the machine would then fail.
  if (!isRoot()) {
    log("throng-agent setup must run as root: it writes /usr/local/bin, /etc/gitconfig and /etc/profile.d.");
    return { ok: false, missing: [], warnings };
  }

  // Every missing item is collected before returning, so one run tells the user
  // everything to install rather than one tool per attempt.
  const missing: string[] = [];
  const toolPaths = new Map<string, string>();
  for (const tool of REQUIRED_TOOLS) {
    const found = (await findOnPath(tool, env.PATH).next()).value;
    if (found) toolPaths.set(tool, found);
    else missing.push(tool);
  }
  const ghSource = await resolveGh(root, env.PATH);
  if (!ghSource) missing.push("gh");
  if (missing.length > 0) {
    log(`Missing prerequisites: ${missing.join(", ")}. Install them with your package manager, then re-run \`throng-agent setup\`.`);
    return { ok: false, missing, warnings };
  }

  // Optional: mise is how the agent installs a project's language toolchains, but
  // the agent itself runs without it.
  if (!(await findOnPath("mise", env.PATH).next()).value) {
    const warning = "mise was not found on PATH. Agents use it to install project toolchains; see https://mise.jdx.dev if your tasks need them.";
    warnings.push(warning);
    log(`Warning: ${warning}`);
  }

  const binDir = join(root, "usr/local/bin");
  const credsInstalled = join(binDir, "throng-creds");
  const ghShim = join(binDir, "gh");
  const ghReal = join(binDir, "gh.real");
  await mkdir(binDir, { recursive: true });

  // Installed as `gh.real`: /usr/local/bin/gh is a shim that fetches a fresh token
  // per invocation, because GH_TOKEN cannot be refreshed once a process has
  // started. This must happen before the shim is written, since the shim lands on
  // the very path a real gh may be sitting at.
  if (ghSource!.kind === "move") {
    // A relative symlink would dangle from its new directory entry, so a symlink
    // is re-pointed at its resolved target instead of being renamed.
    if ((await lstat(ghSource!.from)).isSymbolicLink()) {
      const target = await realpath(ghSource!.from);
      await rm(ghSource!.from);
      await rm(ghReal, { force: true });
      await symlink(target, ghReal);
    } else {
      // rename(2) replaces an existing gh.real atomically.
      await rename(ghSource!.from, ghReal);
    }
  } else if (ghSource!.kind === "link") {
    await rm(ghReal, { force: true });
    await symlink(ghSource!.to, ghReal);
  }

  // Removed first so a symlink at the destination is replaced, not written
  // through to whatever it points at.
  for (const [asset, dest] of [
    ["throng-creds.sh", credsInstalled],
    ["gh-shim.sh", ghShim],
  ] as const) {
    await rm(dest, { force: true });
    await copyFile(join(opts.assetsDir, asset), dest);
    await chmod(dest, 0o755);
  }

  // git config goes in the system file, not the user's, because the agent may run
  // as any uid (docker run is root; E2B's envd is uid 1000) and all of them must
  // see it. With a non-default root the file is redirected with GIT_CONFIG_SYSTEM;
  // at "/" git's compiled-in path is left alone, since that is the one git reads.
  //
  // The config is a constant, so it is written here rather than at initialise.
  // `credential.useHttpPath` is required, not optional: without it git never
  // sends `path=`, so no request can name a repo and everything collapses to the
  // task's default scope. The helper is referenced by absolute path because git
  // invokes helpers through /bin/sh, whose PATH may not include /usr/local/bin.
  // Each key is written with --replace-all (never a plain set or --add), which is
  // what makes a re-run leave exactly one of our values. The keys differ in what
  // happens to values that are not ours:
  //
  //   credential.helper, credential.useHttpPath: replaced outright. throng-creds
  //     must be the ONLY system helper. git asks helpers in order and stops at
  //     the first that answers, so a base image's `store` would get every token
  //     throng-creds hands out written in plain text to ~/.git-credentials and
  //     then serve it ahead of throng-creds — stale after expiry, and across
  //     tasks after a /api/prepare snapshot; a `cache` daemon survives snapshots
  //     the same way. docs/manifest.md promises that throng-creds is the only
  //     helper. useHttpPath is a single boolean, so ours is the only value.
  //   url.https://github.com/.insteadOf: only our value is replaced, via a value
  //     pattern matching it exactly. Other values of the key are independent
  //     rewrites — a base image's `ssh://git@github.com/` is the same key with a
  //     different value — and wiping them would break URLs the image relies on.
  //     When nothing matches, git appends ours.
  const gitEnv: NodeJS.ProcessEnv = { ...env };
  if (root !== "/") {
    await mkdir(join(root, "etc"), { recursive: true });
    gitEnv.GIT_CONFIG_SYSTEM = join(root, "etc/gitconfig");
  }
  const gitConfig: [key: string, value: string, replace: "all-values" | "our-value"][] = [
    ["credential.helper", `${CREDS_PATH} git`, "all-values"],
    ["credential.useHttpPath", "true", "all-values"],
    // `git config url."https://github.com/".insteadOf git@github.com:` in shell
    // quoting: the subsection is the URL.
    ["url.https://github.com/.insteadOf", "git@github.com:", "our-value"],
  ];
  for (const [key, value, replace] of gitConfig) {
    const args = ["config", "--system", "--replace-all", key, value];
    // git reads the pattern as a POSIX extended regex, so the dots in our value
    // are escaped and the pattern anchored: it matches our exact value only.
    if (replace === "our-value") args.push(`^${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
    const result = await run(toolPaths.get("git")!, args, gitEnv);
    if (result.code !== 0) {
      log(`Could not write git config ${key}: ${result.output}`);
      return { ok: false, missing: [], warnings };
    }
  }

  // GIT_TERMINAL_PROMPT=0 is set in three places, and each covers a different set
  // of processes:
  //
  //   startControlServer()'s process.env  -> the runtime and everything DESCENDED
  //                                          from it: the engine, its shells, the
  //                                          agent's `git push` an hour later
  //   /etc/profile.d/throng.sh (this)     -> login shells, whoever starts them —
  //                                          including ones E2B's envd spawns, which
  //                                          are SIBLINGS of the runtime and inherit
  //                                          nothing from it
  //   ENV GIT_TERMINAL_PROMPT=0 in this   -> everything, under `docker run` only.
  //   repo's throng-agent/Dockerfile         A convenience of the prebuilt image:
  //                                          an image built from the README recipe
  //                                          (or any npm install) does not have it,
  //                                          and E2B's resumed runtime ignores it
  //
  // When throng-creds declines or dies — a 403, an unreachable service, an
  // unconfigured sandbox — git falls back to asking for a username. Without a TTY
  // that is an immediate error; WITH one it blocks forever, and a blocked git
  // operation is the worst outcome this design has. A file rather than an ENV
  // because a file is read at shell startup, after any snapshot, whereas an ENV
  // is applied at execve. It is still not total — a non-login `bash -c` reads no
  // profile — but the blocking case needs a TTY, and a TTY means an interactive
  // shell.
  const profile = join(root, "etc/profile.d/throng.sh");
  await mkdir(dirname(profile), { recursive: true });
  await writeFile(profile, "export GIT_TERMINAL_PROMPT=0\n");

  // $HOME and not /run: the agent may run as an unprivileged uid (E2B's envd runs
  // uid 1000), and /run is tmpfs owned root:root 0755, so `mkdir /run/throng` is
  // EACCES there. $HOME is writable without privilege under either, and
  // throng-creds reads the same variable and nothing else.
  const home = env.HOME;
  const throngDir = home && home.startsWith("/") ? join(home, ".throng") : undefined;
  const hadThrongDir = throngDir ? await exists(throngDir) : true;
  const hadCache = throngDir ? await exists(join(throngDir, "cache")) : true;

  // Smoke checks, against the files just installed rather than whatever PATH
  // resolves: `throng-creds git store` proves the script parses and exits 0 (it is
  // the one mode that resolves no paths), and `gh --version` proves the shim finds
  // gh.real and declines cleanly with no config present. The _BIN overrides point
  // both at `root`, which is a no-op at "/".
  const smokeEnv: NodeJS.ProcessEnv = { ...env, THRONG_CREDS_BIN: credsInstalled, GH_REAL_BIN: ghReal };
  let failure: string | undefined;
  try {
    const store = await run(credsInstalled, ["git", "store"], smokeEnv);
    if (store.code !== 0) failure = `Smoke check failed: throng-creds git store exited ${store.code}: ${store.output}`;
    else {
      const version = await run(ghShim, ["--version"], smokeEnv);
      if (version.code !== 0) failure = `Smoke check failed: gh --version exited ${version.code}: ${version.output}`;
    }
  } finally {
    // `gh --version` reaches the cache path and so creates $HOME/.throng/cache,
    // and an installation must start with nothing configured, so it is removed.
    // Only what the smoke check itself created: a re-run on a machine that is
    // already configured must not delete its config.json, which nothing can
    // recreate.
    if (throngDir && !hadThrongDir) await rm(throngDir, { recursive: true, force: true });
    else if (throngDir && !hadCache) await rm(join(throngDir, "cache"), { recursive: true, force: true });
  }
  if (failure) {
    log(failure);
    return { ok: false, missing: [], warnings };
  }

  log(`Installed ${credsInstalled}, the gh shim at ${ghShim} (real gh at ${ghReal}), git system config and ${profile}.`);
  log("Start the agent with: throng-agent");
  return { ok: true, missing: [], warnings };
}
