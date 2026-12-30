// The contract of scripts/changelog-section.sh, which publish.yml uses to build
// a GitHub release body from CHANGELOG.md. Plain node:test, not vitest: scripts/
// is not a workspace, so turbo's `npm test` never sees this file. CI runs it in
// build-test with `node --test scripts/changelog-section.test.mjs`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO, "scripts", "changelog-section.sh");

const FIXTURE = `# Changelog

intro

## v0.5.10 (2026-12-31)

Ten.

## v0.5.1 (2026-12-30)

One.

- **A:** a.

## v0.5.0 (2026-12-29)

Zero.
`;

const section = (tag, path) => execFileSync(SCRIPT, [tag, path], { encoding: "utf8" });

const withFixture = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), "changelog-section-"));
  try {
    const path = join(dir, "CHANGELOG.md");
    writeFileSync(path, FIXTURE);
    fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("prints the section for the tag, blank edges trimmed", () => {
  withFixture((path) => assert.equal(section("v0.5.1", path), "One.\n\n- **A:** a.\n"));
});

test("does not match a longer tag that starts the same", () => {
  withFixture((path) => assert.ok(!section("v0.5.1", path).includes("Ten."), "matched v0.5.10's section"));
});

test("prints nothing for a tag with no section", () => {
  // execFileSync throws on a non-zero exit, so returning at all means exit 0.
  withFixture((path) => assert.equal(section("v0.5.2", path), ""));
});

test("the real CHANGELOG.md has a section for every backfilled tag", () => {
  for (const tag of ["v0.5.0", "v0.5.0-beta.1", "v0.4.3-beta.2", "v0.4.3-beta.1", "v0.4.2"]) {
    assert.notEqual(section(tag, join(REPO, "CHANGELOG.md")).trim(), "", `no section for ${tag}`);
  }
});

test('every heading in the real CHANGELOG.md is "## vX.Y.Z (YYYY-MM-DD)"', () => {
  const lines = readFileSync(join(REPO, "CHANGELOG.md"), "utf8").split("\n");
  for (const line of lines.filter((l) => l.startsWith("## "))) {
    assert.match(line, /^## v\S+ \(\d{4}-\d{2}-\d{2}\)$/);
  }
});
