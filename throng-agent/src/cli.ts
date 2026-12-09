#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runSetup, type SetupOptions, type SetupResult } from "./setup/setup.js";

export interface CliDeps {
  /** Starts the control server. Resolves once it is listening; the server keeps the process alive. */
  start: () => Promise<void>;
  setup: (o: SetupOptions) => Promise<SetupResult>;
  version: () => string;
  out: (s: string) => void;
  err: (s: string) => void;
}

const USAGE = `Usage: throng-agent [command]

Commands:
  start          Start the control server (the default when no command is given)
  setup          Wire this machine for throng-agent; run once, as root, at image build time

Options:
  -v, --version  Print the throng-agent version
  -h, --help     Print this help`;

// Resolved against this file rather than the working directory. In the repo build
// this is throng-agent/dist/creds/ (the build script copies the scripts there); in
// the published package it is <pkg>/dist/creds/ (the pack script does). Either way
// it sits next to cli.js, which is why both put the scripts in dist/creds.
const ASSETS_DIR = fileURLToPath(new URL("./creds/", import.meta.url));

// ../package.json from dist/cli.js is the package's own manifest: the workspace's
// in the repo, and the generated one — with the version stamped at pack time — in
// the published tarball. So `--version` reports what was actually installed.
function packageVersion(): string {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  return manifest.version;
}

const defaults: CliDeps = {
  // A dynamic import, so `--version`, `--help` and `setup` never load the server,
  // express or the engine SDKs. index.js starts the server as a side effect, which
  // also keeps `node dist/index.js` working as an entrypoint on its own.
  start: async () => {
    await import("./index.js");
  },
  setup: runSetup,
  version: packageVersion,
  out: (s) => console.log(s),
  err: (s) => console.error(s),
};

/** Returns the exit code. 0 for `start` means the server was started, not that it stopped. */
export async function main(argv: string[], deps: Partial<CliDeps> = {}): Promise<number> {
  const d: CliDeps = { ...defaults, ...deps };
  const [command] = argv;
  switch (command) {
    case undefined:
    case "start":
      await d.start();
      return 0;
    case "setup":
      try {
        const result = await d.setup({ assetsDir: ASSETS_DIR, log: d.out });
        return result.ok ? 0 : 1;
      } catch (e) {
        // runSetup reports the failures it expects (not root, missing tools) in its
        // result; a throw is an unexpected filesystem error midway. Report it as a
        // failed setup, not a stack trace, so a Dockerfile RUN step fails readably.
        d.err(`throng-agent setup failed: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
      }
    case "-v":
    case "--version":
      d.out(d.version());
      return 0;
    case "-h":
    case "--help":
      d.out(USAGE);
      return 0;
    default:
      d.err(`Unknown command: ${command}\n\n${USAGE}`);
      return 2;
  }
}

// Run only when executed, not when imported (the tests import main). npm installs
// the bin as a symlink, so argv[1] is resolved before comparing it to this file.
function isEntrypoint(): boolean {
  const invoked = process.argv[1];
  if (!invoked) return false;
  try {
    return realpathSync(invoked) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  // exitCode rather than process.exit(): after `start` the listening server must
  // keep the process alive, and for the other commands it lets stdout drain.
  const code = await main(process.argv.slice(2));
  if (code !== 0) process.exitCode = code;
}
