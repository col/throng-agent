#!/usr/bin/env node
// Builds the one release artifact, dist-release/throng-agent.tgz. The npm job
// publishes this exact file and the image installs it, so both ship identical
// bytes and `throng-agent --version` in the image reports the release.
//
// Usage: node scripts/pack-release.mjs [--version <v>]   (default 0.0.0-dev)
// Needs `npm run build` first: the workspace packages are bundled from their
// built dist/, the same output the test suite ran against.
//
// Why the package is assembled here rather than packed from throng-agent/:
// - The workspace packages (@throng/agent-core, throng-agent-claude,
//   throng-agent-codex) are not published, so they are bundled into dist/.
//   Third-party packages stay external and become real dependencies: the Claude
//   Agent SDK resolves its native binary relative to its own install location,
//   which bundling would break.
// - The manifest is generated (throng-agent/package.json stays private, and the
//   version is stamped here, never committed).
// - It ships an npm-shrinkwrap.json derived from the repo lockfile, so registry
//   installs (`npm install -g @throng/agent`) and the image (whose Dockerfile runs
//   `npm ci` in the unpacked tarball) get the dependency versions CI tested.
//   npm ignores a package's shrinkwrap when installing from a local file, so
//   `npm install -g ./throng-agent.tgz` resolves floating versions instead.
//
// stdout is only the tarball's absolute path, so CI can capture it; progress goes
// to stderr.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STAGE_ROOT = join(REPO, ".pack");
const STAGE = join(STAGE_ROOT, "throng-agent");
const OUT_DIR = join(REPO, "dist-release");
const TARBALL = join(OUT_DIR, "throng-agent.tgz");
const EXTERNAL = ["a2a-claude", "a2a-codex", "express"];
const CREDS_SCRIPTS = ["throng-creds.sh", "gh-shim.sh"];

const log = (s) => console.error(`pack-release: ${s}`);
function die(msg) {
  console.error(`pack-release: ${msg}`);
  process.exit(1);
}
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function parseVersion(argv) {
  let version = "0.0.0-dev";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--version" && argv[i + 1] !== undefined) version = argv[++i];
    else if (argv[i].startsWith("--version=")) version = argv[i].slice("--version=".length);
    else die(`unknown argument ${JSON.stringify(argv[i])}. Usage: node scripts/pack-release.mjs [--version <v>]`);
  }
  // No leading "v": CI strips it from the tag, and npm would reject it anyway.
  if (!/^\d+\.\d+\.\d+(-.+)?$/.test(version)) die(`--version ${JSON.stringify(version)} is not a semver version like 1.2.3 or 1.2.3-beta.1`);
  return version;
}

// The root package.json's workspace globs, expanded. Only the two shapes the repo
// uses are supported ("dir/*" and "prefix*"), which avoids a glob dependency.
function workspaceManifests() {
  const manifests = [];
  for (const pattern of readJson(join(REPO, "package.json")).workspaces) {
    const dir = join(REPO, dirname(pattern));
    const re = new RegExp(`^${basename(pattern).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const manifest = join(dir, entry.name, "package.json");
      if (entry.isDirectory() && re.test(entry.name) && existsSync(manifest)) manifests.push(manifest);
    }
  }
  return manifests;
}

// Each external dependency's range comes from the workspace that imports it, so
// the published range is the one the code was written against. Two workspaces
// disagreeing would leave the package's range a guess, so that fails the pack.
function dependencyRanges() {
  const ranges = new Map();
  for (const manifestPath of workspaceManifests()) {
    const manifest = readJson(manifestPath);
    for (const field of ["dependencies", "peerDependencies"]) {
      for (const [name, range] of Object.entries(manifest[field] ?? {})) {
        if (!EXTERNAL.includes(name)) continue;
        const where = `${relative(REPO, manifestPath)} ${field}`;
        const seen = ranges.get(name);
        if (seen && seen.range !== range) die(`${name} is declared as ${seen.range} in ${seen.where} but ${range} in ${where}; align them first`);
        if (!seen) ranges.set(name, { range, where });
      }
    }
  }
  const missing = EXTERNAL.filter((name) => !ranges.has(name));
  if (missing.length > 0) die(`no workspace declares ${missing.join(", ")}`);
  return Object.fromEntries(EXTERNAL.map((name) => [name, ranges.get(name).range]));
}

// Child npm runs must act on the staging dir. `npm run pack:release` exports the
// parent invocation's settings (local_prefix = the repo root, workspace flags…)
// into the environment, so those are dropped; registry and auth settings stay.
function childEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^npm_(package_|lifecycle_|command$|execpath$|node_execpath$|config_(local_prefix|prefix|global_prefix|npm_version|user_agent|workspaces?|include_workspace_root)$)/i.test(key)) {
      delete env[key];
    }
  }
  return env;
}

function run(cmd, args, opts = {}) {
  log(`$ ${cmd} ${args.join(" ")}`);
  // Child stdout goes to our stderr unless captured: stdout is reserved for the path.
  return execFileSync(cmd, args, { cwd: STAGE, env: childEnv(), stdio: ["ignore", opts.capture ? "pipe" : 2, 2], encoding: "utf8" });
}

const version = parseVersion(process.argv.slice(2));
rmSync(STAGE_ROOT, { recursive: true, force: true });
// A stale tarball from an earlier run must not survive a failed pack and be
// picked up by the check or the image build.
rmSync(TARBALL, { force: true });
mkdirSync(STAGE, { recursive: true });

try {
  // 1. Bundle. Two entry points: cli.js is the bin, and index.js stays a working
  // entrypoint on its own (`node dist/index.js` starts the server). With
  // splitting, cli.js's dynamic import("./index.js") resolves to that same
  // index.js rather than a second copy of the server.
  log(`bundling ${version}`);
  const result = await build({
    absWorkingDir: REPO,
    entryPoints: { cli: "throng-agent/src/cli.ts", index: "throng-agent/src/index.ts" },
    outdir: join(STAGE, "dist"),
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "node",
    target: "node20",
    external: EXTERNAL,
    metafile: true,
    logLevel: "warning",
  });
  // Workspace packages resolve through their node_modules symlinks to
  // packages/*/dist, so any input still under node_modules/ is a third-party
  // package that got inlined. It would be missing from the dependencies and the
  // shrinkwrap; make it external (and a dependency) instead.
  const inlined = Object.keys(result.metafile.inputs).filter((p) => p.includes("node_modules/"));
  if (inlined.length > 0) die(`third-party code was bundled; add it to EXTERNAL:\n  ${inlined.join("\n  ")}`);

  // 2. The creds scripts, where cli.js looks for them (dist/creds/, next to it).
  mkdirSync(join(STAGE, "dist/creds"));
  for (const script of CREDS_SCRIPTS) {
    const dest = join(STAGE, "dist/creds", script);
    copyFileSync(join(REPO, "packages/core/src/creds", script), dest);
    chmodSync(dest, 0o755);
  }

  // 3. npm includes README.md and LICENSE from the package root automatically.
  copyFileSync(join(REPO, "README.md"), join(STAGE, "README.md"));
  copyFileSync(join(REPO, "LICENSE"), join(STAGE, "LICENSE"));

  // 4. The published manifest.
  const manifest = {
    name: "@throng/agent",
    version,
    description: "Runs agentic coding platforms (Claude Code, Codex) behind one A2A interface, configured at runtime, for Throng sandboxes.",
    type: "module",
    bin: { "throng-agent": "./dist/cli.js" },
    files: ["dist", "npm-shrinkwrap.json"],
    engines: { node: ">=20" },
    license: "MIT",
    repository: { type: "git", url: "git+https://github.com/col/throng-agent.git", directory: "throng-agent" },
    homepage: "https://github.com/col/throng-agent#readme",
    keywords: ["a2a", "agent", "claude-code", "codex", "sandbox", "e2b"],
    // Scoped packages default to restricted (private) on npm; this makes the
    // package public even if someone publishes without --access public.
    publishConfig: { access: "public" },
    dependencies: dependencyRanges(),
  };
  writeFileSync(join(STAGE, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  // 5. The shrinkwrap. Starting from the repo lockfile makes npm keep every
  // version it already resolves (it only prunes what this package does not
  // need), so the shrinkwrap pins what CI tested. npm 11 because it wrote the
  // repo lockfile; an older npm would drop fields such as `libc` on the way.
  copyFileSync(join(REPO, "package-lock.json"), join(STAGE, "package-lock.json"));
  run("npx", ["-y", "npm@11", "install", "--package-lock-only", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"]);
  run("npx", ["-y", "npm@11", "shrinkwrap"]);
  if (!existsSync(join(STAGE, "npm-shrinkwrap.json"))) die("npm shrinkwrap did not write npm-shrinkwrap.json");

  // 6. Pack, then give the tarball its fixed name (npm names it <name>-<version>.tgz).
  mkdirSync(OUT_DIR, { recursive: true });
  const packed = JSON.parse(run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", OUT_DIR], { capture: true }));
  renameSync(join(OUT_DIR, packed[0].filename), TARBALL);
} finally {
  // 7. The staging dir is scratch; a failed run leaves nothing half-built behind.
  rmSync(STAGE_ROOT, { recursive: true, force: true });
}

// Absolute on purpose: npm reads a bare "dist-release/throng-agent.tgz" as the
// GitHub repo dist-release/throng-agent.tgz, so a relative path is only safe to
// hand to `npm install` with a leading "./".
console.log(TARBALL);
