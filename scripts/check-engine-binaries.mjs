#!/usr/bin/env node
// Checks that an installed throng-agent can find and run both engines' native
// binaries: the Codex CLI that @openai/codex-sdk starts for a2a-codex, and the
// Claude Code CLI that @anthropic-ai/claude-agent-sdk starts for a2a-claude.
// Each is found the way its SDK finds it, then run with --version.
//
// Usage: node scripts/check-engine-binaries.mjs <package-dir>
// <package-dir> is the installed package, e.g. "$(npm root -g)/@throng/agent",
// or throng-agent/ in the repo (its dependencies are hoisted to the root, which
// Node's walk-up resolution reaches). Prints `codex <version> <path>` and
// `claude <version> <path>` and exits 0; otherwise exits 1 with an ::error:: line
// naming each engine that is missing or does not answer, codex first.
//
// Why: both binaries live in optional, per-platform packages, and
// scripts/check-installed-tree.mjs skips absent optional entries (they are other
// platforms' binaries), so an image missing this platform's binary passes it and
// only fails at the first turn. CI's image test runs this script, and a negative
// check deletes the Codex platform package to prove the script then fails.
//
// Neither wrapper is given a path override by throng-agent (codexPathOverride,
// executablePathOverride), so the SDKs' default lookup is the one that matters.
// Plain Node, no dependencies, so it runs inside any image that has throng-agent.
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const dir = process.argv[2];
if (!dir) {
  console.error("Usage: node scripts/check-engine-binaries.mjs <package-dir>");
  process.exit(1);
}

const VERSION_TIMEOUT_MS = 30_000;
const isFile = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
// A require that resolves as a module in <package-dir> would (the file need not exist).
const requireFrom = (file) => createRequire(file);
const packageRequire = requireFrom(join(resolve(dir), "package.json"));

// The directory of package `name` as seen from `fromFile`, by Node's node_modules
// walk. For packages whose `exports` let neither `require` nor `./package.json`
// resolve (@openai/codex-sdk exports only an `import` condition).
function packageDir(fromFile, name) {
  for (const base of requireFrom(fromFile).resolve.paths(name) ?? []) {
    if (existsSync(join(base, name, "package.json"))) return join(base, name);
  }
  throw new Error(`cannot find ${name} from ${dirname(fromFile)}`);
}

// Mirrors findCodexPath() in @openai/codex-sdk's dist/index.js (0.174): target
// triple from process.platform/arch, @openai/codex resolved from the SDK, the
// platform package resolved from @openai/codex, then vendor/<triple>/bin/codex
// (with codex-package.json) or the legacy vendor/<triple>/codex/codex.
const CODEX_TRIPLES = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "android-x64": "x86_64-unknown-linux-musl",
  "android-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
};
const CODEX_PLATFORM_PACKAGES = {
  "x86_64-unknown-linux-musl": "@openai/codex-linux-x64",
  "aarch64-unknown-linux-musl": "@openai/codex-linux-arm64",
  "x86_64-apple-darwin": "@openai/codex-darwin-x64",
  "aarch64-apple-darwin": "@openai/codex-darwin-arm64",
  "x86_64-pc-windows-msvc": "@openai/codex-win32-x64",
  "aarch64-pc-windows-msvc": "@openai/codex-win32-arm64",
};
function findCodex() {
  const triple = CODEX_TRIPLES[`${process.platform}-${process.arch}`];
  if (!triple) throw new Error(`unsupported platform ${process.platform} (${process.arch})`);
  const platformPackage = CODEX_PLATFORM_PACKAGES[triple];
  // a2a-codex imports @openai/codex-sdk; the SDK's own require is created at its dist/index.js.
  const a2aCodex = packageRequire.resolve("a2a-codex");
  const sdkRequire = requireFrom(join(packageDir(a2aCodex, "@openai/codex-sdk"), "dist", "index.js"));
  const codexRequire = requireFrom(sdkRequire.resolve("@openai/codex/package.json"));
  let platformPackageJson;
  try {
    platformPackageJson = codexRequire.resolve(`${platformPackage}/package.json`);
  } catch {
    throw new Error(`${platformPackage} is not installed (an optional dependency of @openai/codex)`);
  }
  const root = join(dirname(platformPackageJson), "vendor", triple);
  const name = process.platform === "win32" ? "codex.exe" : "codex";
  const current = join(root, "bin", name);
  if (isFile(current) && isFile(join(root, "codex-package.json"))) return current;
  const legacy = join(root, "codex", name);
  if (isFile(legacy)) return legacy;
  throw new Error(`no ${name} binary under ${root}`);
}

// Mirrors the SDK's lookup in @anthropic-ai/claude-agent-sdk's sdk.mjs (0.3.x):
// from a require created at the SDK's entry, the first existing
// `@anthropic-ai/claude-agent-sdk-<platform>-<arch>[-musl]/claude[.exe]`, musl
// first on a Linux without glibc, `-android` on Android.
function preferMusl() {
  if (process.platform !== "linux") return false;
  const report = typeof process.report?.getReport === "function" ? process.report.getReport() : null;
  return report != null && report.header?.glibcVersionRuntime === undefined;
}
function findClaude() {
  const sdk = "@anthropic-ai/claude-agent-sdk";
  const { platform, arch } = process;
  const candidates =
    platform === "android"
      ? [`${sdk}-linux-${arch}-android`]
      : platform === "linux"
        ? preferMusl()
          ? [`${sdk}-linux-${arch}-musl`, `${sdk}-linux-${arch}`]
          : [`${sdk}-linux-${arch}`, `${sdk}-linux-${arch}-musl`]
        : [`${sdk}-${platform}-${arch}`];
  const exe = platform === "win32" ? ".exe" : "";
  // The SDK is nested under a2a-claude/node_modules (a2a-claude pins its version).
  const sdkRequire = requireFrom(requireFrom(packageRequire.resolve("a2a-claude")).resolve(sdk));
  for (const pkg of candidates) {
    try {
      const path = sdkRequire.resolve(`${pkg}/claude${exe}`);
      if (existsSync(path)) return path;
    } catch {}
  }
  throw new Error(`none of ${candidates.join(", ")} is installed (optional dependencies of ${sdk})`);
}

function version(path) {
  const r = spawnSync(path, ["--version"], { encoding: "utf8", timeout: VERSION_TIMEOUT_MS });
  if (r.error) throw new Error(`${path} --version failed: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${path} --version exited ${r.status ?? r.signal}: ${(r.stderr || r.stdout).trim()}`);
  const v = r.stdout.match(/\d+\.\d+\.\d+\S*/)?.[0];
  if (!v) throw new Error(`${path} --version printed no version: ${r.stdout.trim()}`);
  return v;
}

let failed = 0;
for (const [engine, find] of [["codex", findCodex], ["claude", findClaude]]) {
  try {
    const path = find();
    console.log(`${engine} ${version(path)} ${path}`);
  } catch (e) {
    // First line only: a resolve error appends its require stack.
    console.error(`::error::${engine} engine binary missing or broken: ${e.message.split("\n")[0]}`);
    failed++;
  }
}
process.exit(failed ? 1 : 0);
