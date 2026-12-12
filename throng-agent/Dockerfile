# syntax=docker/dockerfile:1

# Built from the release tarball, not from the workspace: dist-release/throng-agent.tgz
# must be in the build context, so run `npm run build && npm run pack:release`
# first (CI does). The npm job publishes that same file, so the image and the npm
# package ship identical bytes, and the image is wired by `throng-agent setup`
# exactly as a custom image is (throng-agent/test/ubuntu.Dockerfile is that
# recipe) — it is the living reference for the package path, not a separate
# build of the agent.
FROM node:24-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates git build-essential gpg wget curl jq \
      autoconf m4 libncurses-dev libssl-dev automake \
      libxml2-utils ca-certificates inotify-tools rsync \
 && install -dm 755 /etc/apt/keyrings \
 && wget -qO - https://mise.jdx.dev/gpg-key.pub \
      | gpg --dearmor -o /etc/apt/keyrings/mise-archive-keyring.gpg \
 && echo "deb [signed-by=/etc/apt/keyrings/mise-archive-keyring.gpg arch=$(dpkg --print-architecture)] https://mise.jdx.dev/deb stable main" \
      > /etc/apt/sources.list.d/mise.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends mise \
 && rm -rf /var/lib/apt/lists/*
# GitHub CLI. Agents reach for `gh pr create`; without it they fall back to
# hand-rolled curl calls against api.github.com, scraping the token out of git's
# credential helper to do it (observed in a live run).
#
# Installed system-wide into /usr/local/bin, which is on the image's default PATH
# — so unlike mise's user-local shims this needs no /etc/profile.d wiring to reach
# the shells the agent spawns. Pinned rather than apt-sourced: the image is the
# unit of promotion (DEV_VERSION/PROD_VERSION), so a rebuild of "the same" version
# must not quietly pick up a different gh. `dpkg --print-architecture` keeps a
# local arm64 build working even though E2B runs amd64; the final `gh.real
# --version` turns a bad URL into a failed build instead of a missing binary at
# runtime.
#
# Installed as `gh.real`: /usr/local/bin/gh is a shim that fetches a fresh token
# per invocation, because GH_TOKEN cannot be refreshed once a process has
# started. Because this image owns both names, PATH ordering cannot resolve to
# the wrong one. `throng-agent setup` (below) finds gh.real here and installs the
# shim over /usr/local/bin/gh.
ARG GH_VERSION=2.107.0
RUN arch="$(dpkg --print-architecture)" \
 && tarball="gh_${GH_VERSION}_linux_${arch}.tar.gz" \
 && wget -qO "/tmp/${tarball}" \
      "https://github.com/cli/cli/releases/download/v${GH_VERSION}/${tarball}" \
 && wget -qO "/tmp/gh_${GH_VERSION}_checksums.txt" \
      "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_checksums.txt" \
 && (cd /tmp && grep " ${tarball}$" "gh_${GH_VERSION}_checksums.txt" | sha256sum -c -) \
 && tar -xzf "/tmp/${tarball}" -C /tmp \
 && install -m 0755 "/tmp/gh_${GH_VERSION}_linux_${arch}/bin/gh" /usr/local/bin/gh.real \
 && rm -rf "/tmp/${tarball}" "/tmp/gh_${GH_VERSION}_checksums.txt" "/tmp/gh_${GH_VERSION}_linux_${arch}" \
 && gh.real --version
# throng-agent itself, from the tarball, with the dependency tree pinned to the
# npm-shrinkwrap.json it ships. Not `npm install -g <tarball>`: npm honours a
# package's shrinkwrap only when installing from the registry (the registry marks
# the manifest `_hasShrinkwrap` at publish time; a local file never has it), so
# that would give this image floating dependency versions — not the tree CI
# tested and not what `npm install -g @throng/agent` gets. Instead the tarball is
# unpacked where `npm install -g` would have put it (tar's `package/` prefix
# stripped), `npm ci` installs exactly the shrinkwrap (npm ci reads
# npm-shrinkwrap.json as its lockfile, and fails if it disagrees with
# package.json), and the bin is linked by hand, as npm would have. CI checks the
# installed tree against the shrinkwrap. `--no-same-owner` because the build runs
# as root and the files must not keep whatever uid the archive recorded; their
# modes stay world-readable for E2B's uid 1000. The npm cache is dropped so it
# does not ship in /root.
#
# `throng-agent setup` then wires the machine: /usr/local/bin/throng-creds, the
# gh shim, the git system config and /etc/profile.d/throng.sh, with smoke checks.
# Why each piece exists is documented next to the code that writes it, in
# throng-agent/src/setup/setup.ts. It fails the build, listing what is missing,
# if a prerequisite (git, bash, curl, jq, gh) is not installed above.
COPY dist-release/throng-agent.tgz /tmp/
RUN root="$(npm root -g)" \
 && mkdir -p "$root/@throng/agent" \
 && tar -xzf /tmp/throng-agent.tgz -C "$root/@throng/agent" --strip-components=1 --no-same-owner \
 && rm /tmp/throng-agent.tgz \
 && cd "$root/@throng/agent" \
 && npm ci --omit=dev --no-audit --no-fund \
 && npm cache clean --force \
 && ln -s "$root/@throng/agent/dist/cli.js" /usr/local/bin/throng-agent \
 && throng-agent setup
# Legacy entrypoint, TEMPORARY: the throng_e2b_templates templates start the agent
# with `node /app/throng-agent/dist/index.js`, the path the image used when it was
# built from the workspace. This one-line module starts the installed package
# instead (importing its index.js starts the server). The package.json makes the
# file an ES module so `import` parses. The path of the installed package is
# resolved now and baked in, so the file does not depend on PATH or on which node
# runs it. WORKDIR /app is kept only because it was always the image's working
# directory. Remove both files, and the WORKDIR, once every throng_e2b_templates
# template starts `throng-agent`.
RUN mkdir -p /app/throng-agent/dist \
 && printf '{"type":"module"}\n' > /app/throng-agent/package.json \
 && printf 'import "%s/@throng/agent/dist/index.js";\n' "$(npm root -g)" > /app/throng-agent/dist/index.js
WORKDIR /app
# Every ENV below is belt and braces. None of them reaches production.
#
# E2B's agent runtime process inherits NO image ENV and no template `setEnvs`:
# the runtime is started during template build and captured in the snapshot, and
# the environment it is resumed with is scrubbed down to roughly E2B_*, HOME,
# LOGNAME, PATH, PWD and USER. Measured on a live sandbox — not even LANG
# survives, despite the line below. `docker run` DOES inherit image ENV, which is
# how an image-only mechanism could look verified and still be dead in
# production. So: nothing the runtime needs may come from here. It must come
# from a code default, from /api/initialise, or from a file (which is what
# `throng-agent setup` writes).
#
# These stay because they cost nothing and are correct for `docker run`, which is
# how the image is exercised standalone.
#
# GIT_TERMINAL_PROMPT: when throng-creds declines or dies — a 403, an unreachable
# service, an unconfigured sandbox — git falls back to asking for a username.
# Without a TTY that is an immediate error; WITH one it blocks forever, and the
# standalone recipe in docs/development.md reaches in over `docker exec`. A
# blocked git operation is the worst outcome this design has, which is why it is
# set three times (see the GIT_TERMINAL_PROMPT note in
# throng-agent/src/setup/setup.ts).
# Under E2B this ENV does nothing at all, and an image built from the README
# recipe does not have it.
ENV GIT_TERMINAL_PROMPT=0
# CONTROL_PORT: the runtime's own default is 8080, which is what E2B gets.
ENV CONTROL_PORT=8080
# node:24-trixie-slim (Debian 13) sets no LANG, so every process in the sandbox inherits
# the `C` locale. That makes locale-sensitive toolchains misbehave on non-ASCII
# paths and output. `C.UTF-8` is built into glibc >= 2.35, so it needs no
# `locales` package and no locale-gen. Note that this one is `docker run` only
# and has no runtime counterpart yet: under E2B the sandbox really is in the `C`
# locale.
ENV LANG=C.UTF-8
EXPOSE 8080 3030
CMD ["throng-agent"]
