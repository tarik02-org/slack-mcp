#!/usr/bin/env bash
# Copies the bundle and the built binaries into out/, named for the release: collect-binaries.sh <label>
set -euo pipefail
label="$1"
mkdir -p out
if [ -f packages/server/dist/server.mjs ]; then
  cp packages/server/dist/server.mjs "out/slack-mcp-$label.mjs"
fi
# Cross-built binaries are named server-<platform>-<arch>; a native build is `server`.
native="$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')"
for binary in packages/server/build/server*; do
  target="${binary##*/server-}"
  [ "$target" = "$binary" ] && target="$native"
  cp "$binary" "out/slack-mcp-$label-$target"
done
ls -l out
