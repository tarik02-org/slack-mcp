---
"@slack-mcp/server": minor
---

Signed-in subscriptions now end after 7 days without a read of their resource, so forgotten watches stop
using up `limits.maxSubscriptions`. `ttl_minutes` accepts up to 10080 (7 days). Subscriptions created
before this change keep no expiry.
