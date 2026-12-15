#!/usr/bin/env bash
# Deletes the image version tagged pr-<n> from GHCR, if any: delete-preview-image.sh <pr number>
set -euo pipefail
pr="$1"
owner="${GITHUB_REPOSITORY_OWNER}" package="$(basename "${GITHUB_REPOSITORY,,}")"
scope="orgs/$owner"
gh api "$scope" > /dev/null 2>&1 || scope="users/$owner"
ids="$(gh api --paginate "$scope/packages/container/$package/versions" \
  --jq ".[] | select(.metadata.container.tags | index(\"pr-$pr\")) | .id" 2>/dev/null || true)"
for id in $ids; do
  gh api -X DELETE "$scope/packages/container/$package/versions/$id"
done
