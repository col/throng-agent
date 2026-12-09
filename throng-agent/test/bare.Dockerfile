# ubuntu.Dockerfile without jq and gh, with the package installed but setup NOT
# run. CI's `package` job runs `throng-agent setup` in it and expects a non-zero
# exit whose output names both missing tools: setup must refuse an incomplete
# machine, listing everything to install, rather than wire half of it.
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs
COPY dist-release/throng-agent.tgz /tmp/
RUN npm install -g /tmp/throng-agent.tgz
