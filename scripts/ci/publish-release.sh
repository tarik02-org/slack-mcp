#!/usr/bin/env bash
# Creates the GitHub Release of a tag with its changelog section and out/* as assets: publish-release.sh <version>
set -euo pipefail
version="$1"
notes="$(awk -v v="## $version" '$0 == v {found = 1; next} found && /^## / {exit} found' packages/server/CHANGELOG.md || true)"
gh release create "v$version" out/* --title "v$version" --notes "${notes:-Release $version}" --verify-tag
