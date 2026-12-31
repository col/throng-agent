![Throng Agent logo](https://raw.githubusercontent.com/col/throng-agent/main/docs/logo.png)

# Throng Agent

Throng Agent runs agentic coding platforms (Claude Code, Codex) behind one interface, the [A2A (Agent to Agent) protocol](https://github.com/a2aproject/A2A). It starts with nothing configured: a `POST /api/initialise` call supplies the repositories, credentials and agent settings for a task, so one image serves many agent configurations without rebuilds.

It is designed for ephemeral sandboxes such as [E2B](https://e2b.dev/), one sandbox per task. You can run the prebuilt image, or install the npm package into an image of your own.

## Option 1: the prebuilt image

`ghcr.io/col/throng-agent:<version>` has throng-agent installed and set up, plus [mise](https://mise.jdx.dev) and common build tools, on `node:24-trixie-slim`. Image tags match the npm versions. As an E2B template:

```ts
import { Template, waitForPort } from 'e2b'

export const template = Template()
  .fromImage('ghcr.io/col/throng-agent:0.4.0')
  .setEnvs({
    // No effect on the agent under E2B: set runtime env in the start command (see "Running it").
    CONTROL_PORT: '8080',
    WORKSPACE_DIR: '/home/user/workspace',
    ADVERTISE_PROTOCOL: 'https',
  })
  .setStartCmd('throng-agent', waitForPort(8080))
```

## Option 2: build your own image

Install the [`@throng/agent`](https://www.npmjs.com/package/@throng/agent) package on any Linux base that meets the requirements below, and run `throng-agent setup` while building the image. On Ubuntu 24.04:

```dockerfile
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git jq gh
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && apt-get install -y nodejs
RUN npm install -g @throng/agent && throng-agent setup
CMD ["throng-agent"]
```

Node comes from NodeSource because Ubuntu 24.04's own `nodejs` package is version 18, which is too old. CI builds and runs this recipe on every change.

Push the image to a registry E2B can pull from, and use it in place of the prebuilt one:

```ts
export const template = Template()
  .fromImage('registry.example.com/my-throng-agent:1')
  .setStartCmd('throng-agent', waitForPort(8080))
```

## Requirements for a custom image

| Requirement | Notes |
| --- | --- |
| Linux (glibc) | |
| Node.js 20 or later | |
| `git`, `bash`, `curl`, `jq` | |
| GitHub CLI (`gh`) | Agents use it for pull requests. |
| [mise](https://mise.jdx.dev) (optional) | Agents use it to install a project's toolchains. `setup` warns if it is missing. |
| A writable `$HOME` | `HOME` must be set. The agent keeps its config, token cache and workspace there. |
| Root during the image build | For `throng-agent setup`. The agent itself runs as any user. |

### What `setup` does

- Checks that it is running as root and that `git`, `bash`, `curl`, `jq` and `gh` are on `PATH`. If anything is missing it lists all of it and writes nothing.
- Installs the git credential helper `/usr/local/bin/throng-creds`, which fetches short-lived GitHub tokens for the task.
- Installs a `gh` shim at `/usr/local/bin/gh` that fetches a fresh token on every call. The real `gh` is kept as `/usr/local/bin/gh.real`.
- Writes git's system config: the credential helper, `credential.useHttpPath`, and a rewrite of `git@github.com:` URLs to HTTPS.
- Writes `/etc/profile.d/throng.sh` (`GIT_TERMINAL_PROMPT=0`, so git never waits on a password prompt), then smoke-tests the helper and the shim.

It is safe to run again. It does not install packages, set the agent's environment, or start anything.

## Running it

`throng-agent` (or `throng-agent start`) starts the control server. The A2A server starts on port 3030 once a task is initialised. `throng-agent --help` lists the other commands.

| Variable | Default | |
| --- | --- | --- |
| `CONTROL_PORT` | `8080` | Port of the control API. |
| `WORKSPACE_DIR` | `$HOME/workspace` | Where repositories are cloned. |
| `ADVERTISE_PROTOCOL` | `https` | Protocol of the URL in the A2A agent card. `https` suits a TLS-terminating proxy such as E2B's. |
| `LANG` | unset | `C.UTF-8` recommended, so toolchains handle non-ASCII paths and output. |
| `THRONG_INIT_TOKEN` | unset | If set, `/api/initialise` and `/api/prepare` require `Authorization: Bearer <token>`. Unset, they are open, so keep the control port private. |

**Under E2B, the agent does not see the image's `ENV` or the template's `setEnvs`.** E2B starts the agent while building the template and snapshots it, and that process gets neither. The defaults above are what runs there. To change a value, set it in the start command itself, for example `setStartCmd('LANG=C.UTF-8 throng-agent', waitForPort(8080))`.

## Configuring a task

The control API, on `CONTROL_PORT`:

| Endpoint | |
| --- | --- |
| `GET /healthz` | `{"status":"ok"}` once the server is listening. |
| `GET /api/status` | The task's state: `uninitialised`, `booting`, `cloning`, `setup`, `prepared`, `ready` or `failed` (with the error), and, once setup starts, `setup.steps`: each setup command's `started_at`, `duration_ms` and `exit_code`, in manifest order. |
| `POST /api/initialise` | Takes a manifest, clones the repositories, runs the setup commands and starts the agent. Answers `202`, then poll `/api/status` for `ready`. |
| `POST /api/prepare` | Clones and sets up the workspace without starting an agent, so the sandbox can be snapshotted and reused for every task in a project. |

A minimal manifest:

```json
{
  "repos": [{ "url": "https://github.com/acme/app", "ref": "main", "dest": "app", "primary": true }],
  "setup_commands": ["npm install"],
  "github_token": "ghp_…",
  "agent": {
    "platform": "claude",
    "auth": { "type": "api_key", "token": "sk-…" },
    "claude": { "model": "claude-opus-5" }
  }
}
```

[docs/manifest.md](https://github.com/col/throng-agent/blob/main/docs/manifest.md) is the full reference: auth and billing, fetching short-lived GitHub tokens instead of a static one, commit identity, MCP servers, structured output, and preparing a workspace.

## Developing

```bash
npm ci
npm run build
npm test
```

[docs/development.md](https://github.com/col/throng-agent/blob/main/docs/development.md) covers the packages in this repo, adding an engine, and running the prebuilt image standalone with `docker run`.

Releases are listed in [CHANGELOG.md](https://github.com/col/throng-agent/blob/main/CHANGELOG.md) and on the [releases page](https://github.com/col/throng-agent/releases).

## Licence

[MIT](https://github.com/col/throng-agent/blob/main/LICENSE)
