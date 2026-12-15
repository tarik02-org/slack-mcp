---
"@slack-mcp/server": minor
"@slack-mcp/slack": minor
---

First release: Slack MCP server with passthrough and hosted (Slack OAuth) modes, parity tools,
subscriptions pushed over MCP (resource updates, GET SSE, Events extension) and signed webhooks.
Transports: sessionful or stateless Streamable HTTP, and stdio (`slack-mcp stdio`); also runs on
Cloudflare Workers (D1, deployed with Alchemy). Clients can
narrow the tools (`tools`, `toolsets`, `read_only`) and, where the app allows, set the attribution
text. Observability: log level and format, OTLP export, Prometheus metrics.
