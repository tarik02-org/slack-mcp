# slack-mcp

A self-hosted Slack MCP server with full Block Kit and mrkdwn support, a forced attribution footer, real-time event subscriptions, and signed webhooks.

It covers the tool surface of `mcp.slack.com` (except drafts, which have no public Slack API) and adds message editing/deletion, reaction removal, live subscriptions pushed over MCP, and outgoing webhooks.

## Quick start

### 1. Local stdio (bring your own token)

Runs a single-user passthrough server over `stdin`/`stdout` with an in-memory database and no config file required:

```bash
# Directly via mise (Linux, macOS, Windows — auto-downloads the signed binary + verifies SHA256SUMS)
SLACK_USER_TOKEN=xoxp-... mise x github:tarik02/slack-mcp -- slack-mcp stdio

# Or from a downloaded release binary
SLACK_USER_TOKEN=xoxp-... ./slack-mcp stdio

# Or from the bundled file (requires Node >= 26)
SLACK_USER_TOKEN=xoxp-... node slack-mcp.mjs stdio
```

Optional environment variables in stdio mode:

- `SLACK_APP_TOKEN=xapp-...` — enables Socket Mode event subscriptions
- `SLACK_MCP_TOOLS`, `SLACK_MCP_TOOLSETS`, `SLACK_MCP_READ_ONLY=1` — narrow exposed tools
- `SLACK_MCP_ATTRIBUTION` — override attribution footer text (when allowed by config)
- `SLACK_MCP_CONFIG` — path to a YAML config file

### 2. Docker (HTTP, passthrough or hosted OAuth)

Copy [`config.example.yaml`](config.example.yaml) to `config.yaml`, set your secrets via environment variables or mounted files, and run:

```bash
docker run --rm -p 8080:8080 \
  -v "$PWD/config.yaml:/config/config.yaml:ro" \
  -v slack-mcp-data:/data \
  -e SLACK_MCP_ENCRYPTION_KEY="$(head -c32 /dev/urandom | base64)" \
  ghcr.io/tarik02/slack-mcp:latest
```

The MCP endpoint is served at `http://localhost:8080/mcp` and health checks at `GET /healthz`.

### 3. Cloudflare Workers

`packages/cloudflare` deploys the request-scoped worker (`@slack-mcp/worker`) on Cloudflare Workers with D1 and cron via Alchemy:

```bash
pnpm --filter @slack-mcp/cloudflare run dev
```

## Auth modes

Both modes run in the same server; the `Authorization` header picks the mode.

|                  | Passthrough                                                                        | Hosted (Slack OAuth)                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Credential**   | `Bearer xoxp-…` (or rotating `xoxe.xoxp-…`) + optional `X-Slack-App-Token: xapp-…` | MCP OAuth 2.1 access + refresh tokens issued by Better Auth after Slack sign-in                         |
| **Stored state** | No tokens stored; ephemeral subscriptions and webhooks                             | Sealed Slack user tokens (AES-256-GCM), auto-refreshed rotating tokens, durable subscriptions, webhooks |
| **Events**       | Client's `X-Slack-App-Token` while subscribed, or server-configured app feed       | Server-held Socket Mode or HTTP Events API (`/slack/events/:appId`) per configured app                  |

Access can be restricted in every mode (including stdio) via `access: { teams, users }`.

## Tools

Tool names omit the `slack_` prefix.

| Toolset           | Tools                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Search**        | `search_messages` (public by default, compact output; `include_private`, `full`), `search_files`, `search_channels`, `search_users`, `search_emojis` |
| **Read**          | `read_channel`, `read_thread`, `read_user`, `list_channel_members`, `list_user_channels`, `get_reactions`                                            |
| **Write**         | `send_message`, `schedule_message`, `edit_message`, `delete_message`, `create_conversation`                                                          |
| **Reactions**     | `add_reaction`, `remove_reaction`                                                                                                                    |
| **Canvases**      | `read_canvas`, `create_canvas`, `edit_canvas`                                                                                                        |
| **Files**         | `upload_file`, `read_file`                                                                                                                           |
| **Lists**         | `read_list`, `create_list`, `update_list`, `add_list_record`, `update_list_record`                                                                   |
| **Subscriptions** | `subscribe`, `list_subscriptions`, `unsubscribe`                                                                                                     |
| **Webhooks**      | `webhooks_create`, `webhooks_list`, `webhooks_delete`, `webhooks_test`, `webhooks_deliveries`, `webhooks_rotate_secret`                              |

> **Note:** Drafts (`send_message_draft`) are not supported because Slack exposes no public API for drafts.

## Highlights

- **Full mrkdwn & Block Kit** — pass `blocks` directly alongside `text` fallback; plain text messages are split into `section` blocks automatically.
- **Forced attribution footer** — every sent, scheduled, or edited message ends with a `context` block (`block_id: mcp_attribution_footer`) that cannot be stripped or spoofed.
- **Automatic `@mention` resolution** — unambiguous `@handle` mentions in message text are rewritten to `<@U…>` using a cached workspace directory.
- **Per-client tool narrowing** — pass `?toolsets=reading,search`, `?tools=…`, `?read_only=1`, or `?attribution=…` on `/mcp` (or matching `X-Slack-MCP-*` headers). Deployments can also disable subsystems or deny tools globally under `features`.
- **Live subscriptions & signed webhooks** — subscribe to threads, channels, DMs, mentions, or `addressed_to_me`; receive events via MCP resource notifications / SSE, the MCP Events extension, or outgoing webhooks signed with Standard Webhooks or GitHub HMAC-SHA256, guarded by SSRF egress checks and one-time secret claim links.
- **Observability** — structured logs (`pretty`, `json`, `logfmt`), OTLP/HTTP export (traces, logs, metrics), and optional Prometheus `/metrics`.

## Configuration

Configuration lives in a single YAML file (`SLACK_MCP_CONFIG`, default `config.yaml`). Secrets are never written inline — use secret tags instead:

- `!env VAR` — required environment variable
- `!env? VAR` — optional environment variable
- `!file /path` — read from file (e.g. Kubernetes secret mount)

See [`config.example.yaml`](config.example.yaml) for all options and [`docs/design.md`](docs/design.md) for the full architecture.

## Development

Toolchain versions are managed with `mise` (Node 26, pnpm 12, `actionlint`, `shellcheck`):

```bash
mise install
pnpm install
pnpm check        # generated client check, formatting, lint, type-check, unit tests
pnpm start        # run the Node server from source
```

### Workspace packages

- `packages/slack` — generated Slack Web API client (`pnpm generate`) + transport, errors, and Socket Mode
- `packages/core` — runtime-agnostic domain (config, auth, tools, events, subscriptions, webhooks, repositories)
- `packages/server` — Node runtime (HTTP, stdio, SQLite, pinned egress) and packaging
- `packages/worker` — request-scoped server for fetch runtimes (stateless MCP, Web Crypto)
- `packages/cloudflare` — Cloudflare Workers deployment (Alchemy, D1, cron)
- `packages/ci` — release, packaging, and preview CLI (`node packages/ci/src/main.ts`)

### Packaging

```bash
# Single self-contained bundle (packages/server/dist/server.mjs)
pnpm --filter @slack-mcp/server run pack

# Single executable for this host (packages/server/build/server)
pnpm --filter @slack-mcp/server run pack:exe

# Cross-build executables (presets: linux, macos, windows, all, or comma-separated targets)
node packages/ci/src/main.ts pack-exe all
```

> All 6 binaries (Linux, macOS, Windows × x64/arm64) can be cross-built from Linux; macOS binaries require `codesign --sign - --force` on a macOS host.

## License

[MIT](LICENSE)
