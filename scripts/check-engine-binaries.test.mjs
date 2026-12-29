// The contract of scripts/check-engine-binaries.mjs, run against the repo's own
// node_modules tree. Plain node:test, not vitest: scripts/ is not a workspace, so
// turbo's `npm test` never sees this file. CI runs it in build-test with
// `node --test scripts/check-engine-binaries.test.mjs`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO, "scripts", "check-engine-binaries.mjs");

const run = (dir) => spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8", timeout: 120_000 });

test("resolves both engine binaries from the workspace tree and reports their versions", () => {
  // throng-agent/ is the package the release tarball is assembled from; its
  // dependencies are hoisted to the repo root, which Node's walk-up reaches.
  const r = run(join(REPO, "throng-agent"));
  assert.equal(r.status, 0, `exit ${r.status}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  const lines = r.stdout.trim().split("\n");
  assert.equal(lines.length, 2, r.stdout);
  assert.match(lines[0], /^codex \d+\.\d+\.\d+\S* \/\S+\/codex$/);
  assert.match(lines[1], /^claude \d+\.\d+\.\d+\S* \/\S+\/claude$/);
});

test("exits 1 naming codex first when nothing resolves", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-engine-binaries-"));
  try {
    const r = run(dir);
    assert.equal(r.status, 1, `exit ${r.status}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.equal(r.stdout, "");
    const codex = r.stderr.indexOf("::error::codex");
    const claude = r.stderr.indexOf("::error::claude");
    assert.ok(codex >= 0, r.stderr);
    assert.ok(claude > codex, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exits 1 with usage when no package dir is given", () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Usage: node scripts\/check-engine-binaries\.mjs <package-dir>/);
});
