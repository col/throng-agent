#!/usr/bin/env bash
# Prints the CHANGELOG.md section for a tag: the lines after `## <tag> ` up to
# the next `## ` heading, blank edges trimmed. Prints nothing (exit 0) when the
# tag has no section. Used by .github/workflows/publish.yml for the GitHub
# release body.
#
# The heading match is literal (index(), not a regex) because the tag's dots
# would otherwise match any character, and it includes the trailing space so
# `v0.5.1` does not match `## v0.5.10 (...)`.
#
# Usage: scripts/changelog-section.sh <tag> [changelog-path]
set -euo pipefail

awk -v tag="$1" '
  index($0, "## " tag " ") == 1 { found = 1; next }
  found && index($0, "## ") == 1 { exit }
  found {
    sub(/\r$/, "")
    if ($0 == "" && n == 0) next
    lines[++n] = $0
  }
  END {
    while (n > 0 && lines[n] == "") n--
    for (i = 1; i <= n; i++) print lines[i]
  }
' "${2:-CHANGELOG.md}"
