# The README's "build your own image" recipe, on a base with no Node, as CI
# builds it. Two lines differ from the README, because CI cannot install from the
# registry before publishing: the COPY of the locally packed tarball (test-only),
# and the install line, which installs that tarball where the README has
# `npm install -g throng-agent`. CI's `package` job builds this, starts it and
# waits for /healthz, so the recipe cannot rot.
#
# `npm run check:docs` (scripts/check-docs.mjs, run by CI's build-test job) keeps
# the README in step: every FROM, RUN and CMD line here must appear in it
# verbatim, except the install line, which must be exactly
# `RUN npm install -g /tmp/throng-agent.tgz && throng-agent setup` here and
# `RUN npm install -g throng-agent && throng-agent setup` in the README. Change
# the two together.
#
# `npm install -g` of a local tarball ignores the package's npm-shrinkwrap.json
# (npm honours it only for registry installs), so this smoke test gets floating
# dependency versions; CI's image test is the one that checks the pinned tree.
# flock (util-linux) and bash are already in the base image.
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git jq gh
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs
COPY dist-release/throng-agent.tgz /tmp/
RUN npm install -g /tmp/throng-agent.tgz && throng-agent setup
CMD ["throng-agent"]
