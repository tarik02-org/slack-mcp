# @slack-mcp/server

## 0.3.0

### Minor Changes

- b42bd81: `webhooks_create` and `webhooks_rotate_secret` accept an optional `secret`, for receivers that already have one:
  `whsec_<base64>` for Standard Webhooks, any non-empty text for GitHub. It is stored encrypted and never returned,
  and the result then has no claim link. Replacing a secret now also voids earlier claim links.

## 0.2.0

### Minor Changes

- 1a88b94: Signed-in subscriptions now end after `subscriptions.idleDays` (default 7) without a read of their resource,
  so forgotten watches stop using up `limits.maxSubscriptions`. The same setting caps `ttl_minutes` in every
  mode (was 1440). Subscriptions created before this change keep no expiry.

## 0.1.1

### Patch Changes

- 688b791: Package release binaries as `.tar.gz` (Linux/macOS, with executable bit set) and `.zip` (Windows)
  archives containing `slack-mcp` / `slack-mcp.exe` and `LICENSE`.

## 0.1.0

### Minor Changes

- e74f20d: First release: Slack MCP server with passthrough and hosted (Slack OAuth) modes, parity tools,
  subscriptions pushed over MCP (resource updates, GET SSE, Events extension) and signed webhooks.
  Transports: sessionful or stateless Streamable HTTP, and stdio (`slack-mcp stdio`); also runs on
  Cloudflare Workers (D1, deployed with Alchemy). Clients can
  narrow the tools (`tools`, `toolsets`, `read_only`) and, where the app allows, set the attribution
  text. Observability: log level and format, OTLP export, Prometheus metrics.
