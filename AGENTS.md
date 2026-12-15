# slack-mcp

Our own Slack MCP server: parity with mcp.slack.com plus full Block Kit, a forced attribution footer,
event subscriptions and webhooks. Design: [`docs/design.md`](docs/design.md).

## Layout

- `packages/slack`: generated Slack Web API client (`src/web/**`, do not edit by hand) plus hand-written
  transport, errors, and Socket Mode. Regenerate with `pnpm generate`; the lint task fails on drift.
- `packages/server`: the MCP server (config, auth, tools, events, storage, webhooks).

## Commands

- `pnpm install`, `pnpm check` (lint + type-check + tests), `pnpm generate`, `pnpm start`.
- Toolchain: `mise install` (Node 26, pnpm 12).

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
- Tests: `@effect/vitest`, pure logic only (signatures, egress checks, footer injection, config tags). Fake
  only at the network boundary; never mock Slack internals.
- Commit messages: concise, lowercase.
