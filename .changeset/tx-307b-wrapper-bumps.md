---
"throng-agent-claude": minor
"throng-agent-codex": minor
---

Move both wrappers to their current releases: `a2a-claude` 1.1.0 to 1.4.0 and `a2a-codex` 2.1.0 to
2.3.0 (`@a2a-wrapper/core` 3.1.0 to 3.5.0). The engines are unchanged: the Claude Agent SDK stays at
0.3.337 and the Codex SDK at 0.174.0.

**`server.allowedHosts: ["*"]` in both adapters.** Core 3.3.0 added a Host guard that answers `403`
to a request arriving on loopback whose `Host` header is not a known loopback or advertised name.
E2B's in-sandbox forwarder delivers every A2A request on loopback with the sandbox's public name
(`3030-<id>.e2b.dev`) as `Host`, and E2B scrubs `ADVERTISE_HOST`, so the guard would have refused all
control-plane traffic once the bump shipped. The sandbox is the trust boundary and the server binds
`0.0.0.0`, so the guard never applied to non-loopback traffic anyway; `hostname`, `port`,
`advertiseHost` and `advertiseProtocol` are unchanged. Both adapters pin this in their config tests.

**Codex prompt length is logged.** The "starting Codex A2A server" line gains
`developerInstructionsChars`, the length (never the text) of the developer instructions. The Codex
CLI receives them as a command-line argument, which Linux caps at 128 KiB, so an oversized prompt now
shows up in the log before it shows up as a failed spawn.

Changelog items reviewed across the bumps that need no action:

- The new `workspace` block is unused; throng-agent manages the workspace itself.
- `features.runOptions` stays off.
- `agentCard.extensions` is unused.
- `memory` is deprecated and never set.
- The sub-agent bridge rename is unused.
- Core 3.3.1's `canceled` tool state is ACP-only.
- Core 3.3.0's guard also answers `403` to loopback non-read-only requests carrying
  `Sec-Fetch-Site: cross-site`. That is browser-only, and A2A callers are servers.
- The v0.3 agent card's transport label changed from `REST` to `HTTP+JSON`; nothing in Throng reads
  it.
