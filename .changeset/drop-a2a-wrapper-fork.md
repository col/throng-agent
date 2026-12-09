---
"throng-agent-claude": minor
"throng-agent-codex": minor
"throng-agent": patch
---

Move the Claude engine off the `@col/a2a-claude` fork onto upstream `a2a-claude@1.1.0` from npmjs.com, and the Codex engine from `a2a-codex` 1.6.1 to `2.1.0`, both pinned exactly. Everything the fork build carried (`claude.outputFormat`) is in the upstream release. This carries the Claude Agent SDK from 0.3.286 to 0.3.337, and upstream's 1.0 rewrite of the wrapper internals onto `@a2a-wrapper/core@3.1.0`, whose observable A2A behaviour is documented as unchanged. Installing the workspace no longer needs a GitHub token.
