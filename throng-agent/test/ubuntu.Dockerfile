# The README's "build your own image" recipe, on a base with no Node, plus one
# test-only line: the COPY of the locally packed tarball, which a README reader
# gets from the registry instead (`npm install -g throng-agent`). CI's `package`
# job builds this, starts it and waits for /healthz, so the recipe cannot rot. The
# README repeats the RUN lines here verbatim; change the two together.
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
