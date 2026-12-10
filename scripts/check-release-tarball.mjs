#!/usr/bin/env node
// Checks a release tarball made by scripts/pack-release.mjs before anything ships
// it: the npm job publishes this exact file and the image installs it, so a broken
// manifest, a missing creds script or a workspace import left in the bundle would
// reach both. Every check runs and every failure is listed, so one CI run shows
// everything wrong rather than the first problem.
//
// Usage: node scripts/check-release-tarball.mjs <tgz>   (exit 0 = ok, 1 = failures)
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXPECTED_DEPS = ["a2a-claude", "a2a-codex", "express"];
// Bundled into dist at pack time and never published: an import of any of these
// left in the output would fail at install (not on the registry) or at runtime.
const WORKSPACE_PACKAGES = ["@throng/agent-core", "throng-agent-claude", "throng-agent-codex"];

const tgz = process.argv[2];
if (!tgz) {
  console.error("Usage: node scripts/check-release-tarball.mjs <tgz>");
  process.exit(1);
}
if (!existsSync(tgz)) {
  console.error(`check-release-tarball: ${tgz} does not exist (run \`npm run pack:release\` first)`);
  process.exit(1);
}

const failures = [];
const fail = (msg) => failures.push(msg);

const work = mkdtempSync(join(tmpdir(), "throng-release-check-"));
try {
  execFileSync("tar", ["-xzf", resolve(tgz), "-C", work]);
  const pkg = join(work, "package");
  const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
  const isExecutable = (path) => existsSync(path) && (statSync(path).mode & 0o111) !== 0;

  // --- the generated manifest ------------------------------------------------
  const manifestPath = join(pkg, "package.json");
  const manifest = existsSync(manifestPath) ? readJson(manifestPath) : null;
  if (!manifest) {
    fail("package/package.json is missing");
  } else {
    if (manifest.name !== "@throng/agent") fail(`name is ${JSON.stringify(manifest.name)}, expected "@throng/agent"`);
    if (!/^\d+\.\d+\.\d+(-.+)?$/.test(manifest.version ?? "")) fail(`version ${JSON.stringify(manifest.version)} is not semver`);
    if (manifest.bin?.["throng-agent"] !== "./dist/cli.js") fail(`bin.throng-agent is ${JSON.stringify(manifest.bin?.["throng-agent"])}, expected "./dist/cli.js"`);
    // dist/ is ESM; without "type": "module" node would load it as CommonJS and fail.
    if (manifest.type !== "module") fail(`type is ${JSON.stringify(manifest.type)}, expected "module"`);
    if (manifest.publishConfig?.access !== "public") fail(`publishConfig.access is ${JSON.stringify(manifest.publishConfig?.access)}, expected "public"`);
    if (manifest.license !== "MIT") fail(`license is ${JSON.stringify(manifest.license)}, expected "MIT"`);
    if (manifest.engines?.node !== ">=20") fail(`engines.node is ${JSON.stringify(manifest.engines?.node)}, expected ">=20"`);
    if ("private" in manifest) fail("manifest has a private field (npm publish would refuse it)");
    if ("devDependencies" in manifest) fail("manifest has devDependencies");
    const deps = Object.keys(manifest.dependencies ?? {}).sort();
    if (JSON.stringify(deps) !== JSON.stringify(EXPECTED_DEPS)) {
      fail(`dependencies are [${deps.join(", ")}], expected exactly [${EXPECTED_DEPS.join(", ")}]`);
    }
  }

  // --- the shrinkwrap pins what CI tested -------------------------------------
  // Every entry must exist, at the same version, in the repo lockfile: that is the
  // tree the test suite ran against. Compared by package name (the last
  // node_modules/ segment of the path), because the shrinkwrap is rooted at the
  // package and the lockfile at the monorepo, so hoisting differs between them.
  const nameOf = (path) => path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
  const shrinkwrapPath = join(pkg, "npm-shrinkwrap.json");
  if (!existsSync(shrinkwrapPath)) {
    fail("package/npm-shrinkwrap.json is missing");
  } else {
    const lockVersions = new Map();
    for (const [path, entry] of Object.entries(readJson(join(REPO, "package-lock.json")).packages ?? {})) {
      if (!path.includes("node_modules/") || !entry.version) continue;
      const name = nameOf(path);
      if (!lockVersions.has(name)) lockVersions.set(name, new Set());
      lockVersions.get(name).add(entry.version);
    }
    const entries = Object.entries(readJson(shrinkwrapPath).packages ?? {}).filter(([path]) => path !== "");
    if (entries.length === 0) fail("npm-shrinkwrap.json has no dependency entries");
    for (const [path, entry] of entries) {
      if (entry.dev) fail(`shrinkwrap entry ${path} is a dev dependency`);
      if (entry.link) {
        fail(`shrinkwrap entry ${path} is a link (a workspace package leaked in)`);
        continue;
      }
      const name = nameOf(path);
      if (!lockVersions.get(name)?.has(entry.version)) {
        const known = [...(lockVersions.get(name) ?? [])].join(", ") || "absent";
        fail(`shrinkwrap pins ${name}@${entry.version} (${path}); repo package-lock.json has ${known}`);
      }
    }
  }

  // --- files -----------------------------------------------------------------
  const cli = join(pkg, "dist/cli.js");
  if (!existsSync(cli)) fail("dist/cli.js is missing");
  else if (!readFileSync(cli, "utf8").startsWith("#!/usr/bin/env node\n")) fail("dist/cli.js does not start with #!/usr/bin/env node");
  if (!existsSync(join(pkg, "dist/index.js"))) fail("dist/index.js is missing");
  for (const script of ["throng-creds.sh", "gh-shim.sh"]) {
    const path = join(pkg, "dist/creds", script);
    if (!existsSync(path)) fail(`dist/creds/${script} is missing`);
    else if (!isExecutable(path)) fail(`dist/creds/${script} is not executable`);
  }
  for (const file of ["README.md", "LICENSE"]) {
    if (!existsSync(join(pkg, file))) fail(`${file} is missing`);
  }

  // --- no workspace imports survived bundling ----------------------------------
  const specifier = WORKSPACE_PACKAGES.map((p) => p.replace(/[/.-]/g, "\\$&")).join("|");
  const importRe = new RegExp(`(?:\\bfrom\\s*|\\bimport\\s*\\(\\s*|\\brequire\\s*\\(\\s*|\\bimport\\s+)["'](${specifier})(?:/[^"']*)?["']`);
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)]));
  const distDir = join(pkg, "dist");
  if (existsSync(distDir)) {
    for (const file of walk(distDir).filter((f) => /\.(m?js|cjs)$/.test(f))) {
      const match = readFileSync(file, "utf8").match(importRe);
      if (match) fail(`${relative(pkg, file)} imports ${match[1]}, which is not published`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`check-release-tarball: ${tgz} failed ${failures.length} check(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`check-release-tarball: ${tgz} ok`);
