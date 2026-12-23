---
"@slack-mcp/server": minor
---

`webhooks_create` and `webhooks_rotate_secret` accept an optional `secret`, for receivers that already have one:
`whsec_<base64>` for Standard Webhooks, any non-empty text for GitHub. It is stored encrypted and never returned,
and the result then has no claim link. Replacing a secret now also voids earlier claim links.
