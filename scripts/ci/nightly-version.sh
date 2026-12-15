#!/usr/bin/env bash
# Prints x.y.z-nightly.<yyyymmdd>.<sha7> for the checked-out commit.
set -euo pipefail
base="$(jq -r .version packages/server/package.json)"
echo "$base-nightly.$(date -u +%Y%m%d).$(git rev-parse --short=7 HEAD)"
