#!/usr/bin/env node
// Checks that an installed throng-agent's dependency tree is exactly the one its
// npm-shrinkwrap.json pins: every package the shrinkwrap lists is installed at
// the version it lists.
//
// Usage: node scripts/check-installed-tree.mjs <package-dir>   (exit 0 = ok, 1 = mismatches)
// <package-dir> is the installed package, e.g. "$(npm root -g)/@throng/agent".
//
// Used by CI's image test (the Dockerfile's `npm ci` pins the tree) and by the
// release skill after the first registry publish (npm applies a published
// package's shrinkwrap). Not by CI's plain `npm install -g ./throng-agent.tgz`:
// npm ignores the shrinkwrap of a local file, so that tree floats by design.
//
// Why not `npm ls --all`, or checking one dependency's version: `npm ls` passes
// any tree that satisfies the manifests' ranges, and the top-level dependencies
// are pinned exactly by the manifest anyway. What can drift is everything below
// them — a ^ range in a dependency's own manifest (a2a-codex's
// @openai/codex-sdk, say) or express's transitive tree — and only a
// package-by-package comparison with the shrinkwrap sees that.
//
// Optional entries may be absent: they are other platforms' native binaries.
// Plain Node, no dependencies, so it runs inside any image that has throng-agent.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) {
  console.error("Usage: node scripts/check-installed-tree.mjs <package-dir>");
  process.exit(1);
}

const { packages } = JSON.parse(readFileSync(join(dir, "npm-shrinkwrap.json"), "utf8"));
let checked = 0;
let bad = 0;
for (const [path, entry] of Object.entries(packages)) {
  if (path === "") continue;
  let installed;
  try {
    installed = JSON.parse(readFileSync(join(dir, path, "package.json"), "utf8")).version;
  } catch {
    if (entry.optional) continue;
    installed = "missing";
  }
  checked++;
  if (installed !== entry.version) {
    console.log(`::error::${path} is ${installed}, npm-shrinkwrap.json pins ${entry.version}`);
    bad++;
  }
}
console.log(`${checked} installed packages checked against npm-shrinkwrap.json, ${bad} mismatched`);
// A shrinkwrap listing nothing would pass vacuously; the real one lists over a hundred.
if (checked === 0) console.log("::error::npm-shrinkwrap.json lists no installed packages");
process.exit(bad || checked === 0 ? 1 : 0);
