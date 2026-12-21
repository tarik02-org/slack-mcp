---
"@slack-mcp/server": minor
---

Signed-in subscriptions now end after `subscriptions.idleDays` (default 7) without a read of their resource,
so forgotten watches stop using up `limits.maxSubscriptions`. The same setting caps `ttl_minutes` in every
mode (was 1440). Subscriptions created before this change keep no expiry.
