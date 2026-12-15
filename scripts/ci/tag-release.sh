#!/usr/bin/env bash
# After a version PR merges: tags vX.Y.Z (once) and reports it to the workflow.
set -euo pipefail
version="$(jq -r .version packages/server/package.json)"
# 0.0.0 is the unreleased starting point; the first changeset makes the first release.
if [ "$version" = "0.0.0" ] || git ls-remote --exit-code --tags origin "refs/tags/v$version" > /dev/null; then
  echo "released=false" >> "$GITHUB_OUTPUT"
  exit 0
fi
git tag "v$version"
git push origin "v$version"
{ echo "released=true"; echo "version=$version"; } >> "$GITHUB_OUTPUT"
