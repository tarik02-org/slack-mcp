# slack-mcp

Our own Slack MCP server: parity with mcp.slack.com plus full Block Kit, a forced attribution footer,
event subscriptions and webhooks. Design: [`docs/design.md`](docs/design.md).

## Layout

- `packages/slack`: generated Slack Web API client (`src/web/**`, do not edit by hand) plus hand-written
  transport, errors, and Socket Mode. Regenerate with `pnpm generate`; the lint task fails on drift.
- `packages/core`: the domain (config, passthrough and hosted auth, tools, events, subscriptions, storage
  repositories, webhooks), runtime-agnostic. Hosted sign-in is Better Auth (`src/auth/better-auth.ts`);
  Slack OAuth is the only way in. Runtimes provide the platform under `src/services.ts`.
- `packages/server`: the Node runtime (HTTP, stdio, SQLite, pinned egress); the SEA binaries and image.
- `packages/worker`: the request-scoped server for any fetch host (stateless MCP, fetch egress, Web Crypto).
- `packages/cloudflare`: `worker` on Cloudflare via Alchemy (D1, cron, waitUntil); `run dev` runs it locally.

## Commands

- `pnpm install`, `pnpm check` (lint + type-check + tests), `pnpm generate`, `pnpm start`.
- Packaging: `pnpm --filter @slack-mcp/server run pack` (one bundled `dist/server.mjs`), `run pack:exe` (single binary in `build/`).
- Releases: add a changeset (`pnpm changeset`) for user-facing changes; CI steps are the Effect CLI in `packages/ci`
  (`node packages/ci/src/main.ts <command>`), the preview comment in `packages/infra` (Alchemy). Workflows must
  pass `actionlint` (which shellchecks their `run:` blocks).
- Toolchain: `mise install` (Node 26, pnpm 12, actionlint, shellcheck).

## House rules

- Effect 4 everywhere. Namespace imports from subpaths (`import * as Effect from "effect/Effect"`), never the `effect` barrel.
- Every dependency version lives in the pnpm catalog (`pnpm-workspace.yaml`) as a `^` range.
- Strict TS; no `any`, no non-null assertions, no casts outside adapters.
- No `node:*` imports except the commented platform seams listed in `vite.config.ts`. Use `FileSystem`,
  `Path`, `Config`, `Crypto`/`Digest`, `HttpClient`, `Socket`, `Clock`.
- No raw timers; use `Effect.sleep`, `Schedule`, `Effect.timeout`.
- Services: `Name.ts` (tag + shape), `NameLive.ts` (`makeName`, `NameLive`), `NameTest.ts` only when a test needs it.
- Errors: `Schema.TaggedError` with structured fields; handle with `catchTag`/`catchTags`. Broad `catch`/`orDie`
  only at the outermost boundary.
- Decode every boundary with `Schema`; build decoders once at module level.
- Secrets are `Redacted` in memory, encrypted at rest, and never in logs, error messages or tool output.
- Only `packages/server/src/storage` imports `effect/sql` (enforced by lint).
- Tests: `@effect/vitest`, pure logic and the webhook delivery state machine only (signatures, egress checks,
  footer, config tags, routing, mentions). Fake only at the network boundary; never mock Slack internals.
- Patched dependencies live in `patches/` and are pinned exactly in the catalog; each patch says why
  (`docs/design.md` section 11). Bumping `effect` or `@effect/sql-sqlite-node` means re-porting the patch.
- Commit messages: concise, lowercase.
