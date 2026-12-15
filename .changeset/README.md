# Changesets

Describe user-facing changes with `pnpm changeset` (pick `@slack-mcp/server`; the Slack client is
versioned with it). On master, the release workflow opens a "version packages" PR that bumps the
version and writes `CHANGELOG.md`; merging it tags `vX.Y.Z` and publishes the image and binaries.
