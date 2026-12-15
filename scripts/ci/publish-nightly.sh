#!/usr/bin/env bash
# Moves the `nightly` prerelease to this commit and replaces its assets: publish-nightly.sh <version>
set -euo pipefail
version="$1"
git tag -f nightly
git push -f origin refs/tags/nightly
notes="Built from $(git rev-parse --short=7 HEAD) as $version. Image: ghcr.io/${GITHUB_REPOSITORY,,}:nightly"
if gh release view nightly > /dev/null 2>&1; then
  gh release edit nightly --prerelease --title "Nightly ($version)" --notes "$notes"
  for asset in $(gh release view nightly --json assets --jq '.assets[].name'); do
    gh release delete-asset nightly "$asset" --yes
  done
else
  gh release create nightly --prerelease --title "Nightly ($version)" --notes "$notes"
fi
gh release upload nightly out/* --clobber
