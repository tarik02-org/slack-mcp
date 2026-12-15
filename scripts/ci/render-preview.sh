#!/usr/bin/env bash
# Renders the preview manifests of one PR: render-preview.sh <pr number> <image> <out file>
set -euo pipefail
pr="$1" image="$2" out="$3"
work="$(mktemp -d)"
cp -R deploy/k8s/. "$work/"
sed -i "s/PR_NUMBER/$pr/g" "$work/preview/kustomization.yaml" "$work/preview/namespace.yaml"
(cd "$work/preview" && kustomize edit set image "slack-mcp=$image")
mkdir -p "$(dirname "$out")"
kustomize build "$work/preview" > "$out"
