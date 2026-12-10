#!/usr/bin/env node
// Checks the user-facing docs against the repo, so they cannot drift silently:
//
//   1. Every link in README.md and docs/*.md that points into this repo resolves
//      to a file that exists. README.md is also the npm page, where relative
//      links break, so it must link into the repo with absolute GitHub URLs
//      (github.com/col/throng-agent/blob/main/... or raw.githubusercontent.com);
//      those are resolved against the checkout too, and a relative link in it is
//      an error.
//   2. The README's "build your own image" recipe is the one CI builds,
//      throng-agent/test/ubuntu.Dockerfile. Every FROM, RUN and CMD line there
//      appears verbatim in the README, except the install line: CI installs the
//      locally packed tarball (it cannot install from the registry before
//      publishing), and the README installs from the registry instead. So the
//      Dockerfile's install line must be exactly INSTALL_LOCAL, and the README
//      must contain INSTALL_REGISTRY.
//   3. The reference sections moved out of the README still exist, in
//      docs/manifest.md or docs/development.md.
//   4. LICENSE exists and is the MIT licence.
//
// Usage: node scripts/check-docs.mjs   (or npm run check:docs)
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RECIPE = "throng-agent/test/ubuntu.Dockerfile";
const INSTALL_LOCAL = "RUN npm install -g /tmp/throng-agent.tgz && throng-agent setup";
const INSTALL_REGISTRY = "RUN npm install -g @throng/agent && throng-agent setup";
const REPO_URL_PREFIXES = [
  "https://github.com/col/throng-agent/blob/main/",
  "https://github.com/col/throng-agent/tree/main/",
  "https://raw.githubusercontent.com/col/throng-agent/main/",
];
// The old README's section headings, matched against heading text (any level).
const MOVED_HEADINGS = [
  "`agent.auth`",
  "`thinking` and `effort` (claude)",
  "`output_format` (claude)",
  "`credentials`, `github_token` and `user_identity`",
  "`mcp_servers`",
  "`proxy`",
  "Running standalone",
  "Preparing a workspace (project snapshots)",
  "Adding a new engine (e.g. Gemini)",
];

const failures = [];
const fail = (msg) => failures.push(msg);
const read = (path) => (existsSync(join(REPO, path)) ? readFileSync(join(REPO, path), "utf8") : undefined);

// --- 1. Links -----------------------------------------------------------------
const docs = ["README.md", ...readdirSync(join(REPO, "docs")).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];
for (const doc of docs) {
  // Fenced code blocks are not rendered as links, so they are skipped.
  const text = readFileSync(join(REPO, doc), "utf8").replace(/^```[\s\S]*?^```/gm, "");
  for (const [, target] of text.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const path = target.split("#")[0];
    if (path === "") continue; // in-page anchor
    let local;
    const prefix = REPO_URL_PREFIXES.find((p) => path.startsWith(p));
    if (prefix) local = path.slice(prefix.length);
    else if (/^[a-z][a-z0-9+.-]*:/i.test(path)) continue; // some other site
    else if (doc === "README.md") {
      fail(`README.md: relative link ${target} breaks on the npm page; use ${REPO_URL_PREFIXES[0]}...`);
      continue;
    } else local = relative(REPO, resolve(REPO, dirname(doc), decodeURIComponent(path)));
    if (!existsSync(join(REPO, local))) fail(`${doc}: link ${target} -> ${local}, which does not exist`);
  }
}

// --- 2. The recipe ------------------------------------------------------------
const readme = read("README.md") ?? "";
const recipe = read(RECIPE);
if (recipe === undefined) fail(`${RECIPE} is missing`);
else {
  const lines = recipe.split("\n").map((l) => l.trimEnd()).filter((l) => /^(FROM|RUN|CMD)\b/.test(l));
  if (!lines.includes(INSTALL_LOCAL)) fail(`${RECIPE} has no line "${INSTALL_LOCAL}"`);
  for (const line of lines) {
    if (line === INSTALL_LOCAL) continue;
    if (!readme.split("\n").some((l) => l.trimEnd() === line)) fail(`README.md is missing the recipe line from ${RECIPE}: ${line}`);
  }
  if (!readme.split("\n").some((l) => l.trimEnd() === INSTALL_REGISTRY)) fail(`README.md is missing the install line: ${INSTALL_REGISTRY}`);
}

// --- 3. Moved sections --------------------------------------------------------
const headings = new Set(
  ["docs/manifest.md", "docs/development.md"].flatMap((f) =>
    (read(f) ?? "").split("\n").flatMap((l) => {
      const m = /^#{1,6}\s+(.*?)\s*$/.exec(l);
      return m ? [m[1]] : [];
    }),
  ),
);
for (const h of MOVED_HEADINGS) {
  if (!headings.has(h)) fail(`no heading "${h}" in docs/manifest.md or docs/development.md`);
}

// --- 4. Licence ---------------------------------------------------------------
const licence = read("LICENSE");
if (licence === undefined) fail("LICENSE is missing");
else if (!licence.startsWith("MIT License")) fail("LICENSE does not start with \"MIT License\"");

if (failures.length > 0) {
  for (const f of failures) console.error(`check-docs: ${f}`);
  console.error(`check-docs: ${failures.length} problem(s)`);
  process.exit(1);
}
console.log(`check-docs: ok (${docs.length} docs, recipe ${RECIPE}, ${MOVED_HEADINGS.length} moved sections, LICENSE)`);
