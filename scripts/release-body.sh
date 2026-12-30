#!/usr/bin/env bash
# Prints the GitHub release body for a tag: a header line naming the image on
# GHCR, then (after a blank line) the CHANGELOG.md section if the tag has one.
# A tag without a section gets the header line only, so the release job never
# fails because someone tagged without running the release skill. Used by
# .github/workflows/publish.yml.
#
# A prerelease (version contains `-`) does not claim `latest` or the X.Y tag,
# since docker/metadata-action does not apply them to prereleases.
#
# Usage: scripts/release-body.sh <tag> [changelog-path]
set -euo pipefail

TAG="$1"
V="${TAG#v}"

HEADER="Image: \`ghcr.io/col/throng-agent:$V\`"
case "$V" in
  *-*) ;;
  *)
    MAJOR_MINOR="$(echo "$V" | cut -d. -f1,2)"
    HEADER="$HEADER (also tagged \`latest\` and \`$MAJOR_MINOR\`)"
    ;;
esac
echo "$HEADER"

SECTION="$("$(dirname "$0")/changelog-section.sh" "$TAG" "${2:-CHANGELOG.md}")"
if [ -n "$SECTION" ]; then
  echo
  echo "$SECTION"
fi
