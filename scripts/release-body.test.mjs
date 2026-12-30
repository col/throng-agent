// The contract of scripts/release-body.sh, which publish.yml uses to build the
// GitHub release body: an image header line, then the CHANGELOG.md section if
// there is one. Plain node:test, not vitest: scripts/ is not a workspace, so
// turbo's `npm test` never sees this file. CI runs it in build-test with
// `node --test scripts/release-body.test.mjs`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO, "scripts", "release-body.sh");

const FIXTURE = `# Changelog

## v0.6.0-beta.1 (2026-12-31)

Beta.

## v0.5.1 (2026-12-30)

One.
`;

const body = (tag, path) => execFileSync(SCRIPT, [tag, path], { encoding: "utf8" });

const withFixture = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), "release-body-"));
  try {
    const path = join(dir, "CHANGELOG.md");
    writeFileSync(path, FIXTURE);
    fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("stable: header names the image and the moving tags, then the section", () => {
  withFixture((path) =>
    assert.equal(
      body("v0.5.1", path),
      "Image: `ghcr.io/col/throng-agent:0.5.1` (also tagged `latest` and `0.5`)\n\nOne.\n",
    ),
  );
});

test("prerelease: header names only the exact image tag", () => {
  withFixture((path) =>
    assert.equal(
      body("v0.6.0-beta.1", path),
      "Image: `ghcr.io/col/throng-agent:0.6.0-beta.1`\n\nBeta.\n",
    ),
  );
});

test("no section: body is the header line only", () => {
  withFixture((path) =>
    assert.equal(
      body("v0.5.2", path),
      "Image: `ghcr.io/col/throng-agent:0.5.2` (also tagged `latest` and `0.5`)\n",
    ),
  );
});
