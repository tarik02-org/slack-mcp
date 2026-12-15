# slack-mcp design

Our own Slack MCP server. It exists because Slack's official MCP (mcp.slack.com) limits message
formatting and cannot push events. Status markers: **[done]** is implemented, **[stub]** has a
route or type with a TODO, unmarked is designed only.

## 1. Requirements

### Parity with mcp.slack.com

| Area      | Tools                                                                           | Slack methods                                                                       |
| --------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Search    | `search_messages`, `search_files`, `search_channels`, `search_users`            | `search.messages`, `search.files`, `conversations.list`\*, `users.list`\*           |
| Read      | `read_channel`, `read_thread`, `read_user`                                      | `conversations.history`, `conversations.replies`, `users.info`, `users.profile.get` |
| Write     | `send_message` **[done]**, `schedule_message`, `edit_message`, `delete_message` | `chat.postMessage`, `chat.scheduleMessage`, `chat.update`, `chat.delete`            |
| Reactions | `add_reaction`, `remove_reaction`                                               | `reactions.add`, `reactions.remove`                                                 |
| Canvases  | `read_canvas`, `create_canvas`, `edit_canvas`                                   | `files.info` + download, `canvases.create`, `canvases.edit`                         |
| Files     | `upload_file`, `read_file`                                                      | `files.getUploadURLExternal`, `files.completeUploadExternal`, `files.info`          |

\* No search API exists for channels and users: the server pages the list once per token, caches it
for minutes, and matches names locally (as the mention directory already does).

A reply is `send_message` with `thread_ts`. Tool names use `snake_case` (some clients reject dots).

### Extras

- **Full mrkdwn and Block Kit** **[done]**: `text` is passed as mrkdwn; `blocks` is passed through
  as JSON and validated by Slack. Text-only messages become `section` blocks (split at 3000
  characters, at line breaks) so the footer can follow them; `text` stays the notification fallback.
- **Forced attribution footer** **[done]**: the server appends
  `{"type":"context","block_id":"mcp_attribution_footer","elements":[{"type":"mrkdwn","text":"*Sent using* <app>"}]}`
  to every send and edit. A client block with that `block_id` is dropped, so it can be neither
  spoofed nor duplicated. With the footer a message holds at most 49 client blocks. The "Sent with"
  chip next to the author's name needs `mcp_app`, which only mcp.slack.com can set: out of scope.
- **Mention resolution** **[done for outgoing]**: an `@handle` in `text` (outside code, not part of
  an email or an existing `<@U…>`) becomes `<@U…>` when exactly one member has that username or
  display name (spaces ignored, case-insensitive); otherwise it stays as written. The directory is
  `users.list`, cached 10 minutes per token. Incoming, read tools will return `<@U…>` with a
  `mentions` map of id → display name.
- **Subscriptions** **[done in passthrough]** (section 8) and **webhooks** **[done]** (section 9).

## 2. Modes

Both run in one process; the bearer token decides.

|            | Passthrough (bring your own tokens)                                                                                                                                    | Hosted [stub]                                               |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Credential | `Authorization: Bearer xoxp-…` (also `xoxe.xoxp-…`), optional `X-Slack-App-Token: xapp-…`                                                                              | Better Auth access token from the MCP OAuth flow            |
| Stored     | nothing but webhooks the client creates, removed with its last subscription (below)                                                                                    | user, encrypted Slack token, subscriptions, inbox, webhooks |
| Events     | only while subscribed; idle subscriptions end after `ttl_minutes` (default 60, max 1440); Socket Mode with the client's app token                                      | durable; per configured app (Socket Mode, HTTP, or none)    |
| Delivery   | MCP notifications, resource reads, webhooks                                                                                                                            | MCP notifications, inbox replay, webhooks                   |
| Limits     | per token and per client IP: requests/s **[done]**; subscriptions per token **[done]**; one shared Socket Mode connection per app token **[done]**; sessions per token | per user                                                    |
| Admission  | `passthrough.allowedApps` (by `auth.test` `app_id`; empty allows any) **[done]**                                                                                       | the configured apps                                         |

**Passthrough webhooks (deviation from "stores nothing")**: webhooks need a durable queue and an
encrypted secret, so a passthrough client's webhooks are SQLite rows owned by `token:<sha256 of the
user token>`. They are deleted once their owner has had no live subscription for an hour, which
keeps them tied to the session rather than stored for good.

## 3. Configuration

Server settings live in one YAML file named by `SLACK_MCP_CONFIG` (default `config.yaml`); see
[`config.example.yaml`](../config.example.yaml). Secrets never appear in it, only references:

| Tag           | Meaning                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------ |
| `!env NAME`   | the environment variable; missing fails startup with `SecretUnavailable{EnvMissing, NAME}` |
| `!env? NAME`  | optional: missing removes the key (allowed only where the field is optional)               |
| `!file /path` | the file's contents, one trailing newline removed (Kubernetes secret mounts)               |

Loading **[done]** (`packages/server/src/config`):

1. Parse YAML; the tags produce `SecretRef = Env{name, optional} | File{path}` values.
2. Decode against the schema built with `SecretRef` secrets. Errors can only quote references, never values.
3. Resolve every reference through `Config` (env) and `FileSystem` (files).
4. Decode again with `Schema.RedactedFromValue`: the running config only holds `Redacted` secrets.

```yaml
server: { publicUrl, host, port, database, slackApiUrl, encryptionKey: !env? SLACK_MCP_ENCRYPTION_KEY }
apps:
  - id: A0CPGBNNY10
    name: Агєнтура Тараса
    clientId: "167637844023.12798396780034"
    clientSecret: !env APP_AGENTURA_CLIENT_SECRET
    userScopes: [...] # users:read and users:read.email are always added
    events: { _tag: SocketMode, appToken: !file /run/secrets/agentura-xapp } # | { _tag: Http, signingSecret } | { _tag: None }
    attribution: { footer: "*Sent using* {appName}" }
passthrough:
  { enabled: true, allowedApps: [], limits: { requestsPerSecond, maxSockets, maxSubscriptions, maxSessions } }
webhooks:
  { egress: { allow: [{ cidr | host, allowHttp }] }, retry: { maxAttempts, initialDelaySeconds, deactivateAfter } }
```

`server.encryptionKey` (32 bytes, base64) is required for webhooks; without it `webhooks_create`
fails. `server.slackApiUrl` exists to run the server against a local fake Slack.

## 4. Domain model

- **SlackApp** (tenant): `id` (app id), name, client credentials, `EventTransport =
  SocketMode{appToken} | Http{signingSecret} | None`, `AttributionPolicy{footer}`.
- **Workspace**: `teamId`, `enterpriseId`.
- **SlackIdentity**: `teamId`, `userId`, `enterpriseId`, `appId`, `appName` (from `auth.test` or OAuth).
- **Principal** **[done]**: `Passthrough{identity, userToken, appToken?, tokenKey}` |
  `HostedUser{identity, userId}`. `ownerKey(principal)` is `token:<sha256>` or `user:<id>`: what
  subscriptions and webhooks belong to, so a token is never a key or a log field.
- **Credential** **[done]** (`@slack-mcp/slack/credential`): `UserToken | BotToken | AppToken |
  ClientSecret`, with `authorize(credential)` as an exhaustive request transform (bearer, or HTTP
  Basic for `oauth.v2.access`).
- **Subscription** **[done in passthrough]**: `target = Channel{channel} | Thread{channel, threadTs}
  | Mentions | DirectMessages | AddressedToMe`, `filters{includeOwn}`, `sinks{mcp, webhookId}`,
  `status = Active | Ended{Expired | Unsubscribed | FeedFailed}`, idle lifetime, and for
  `AddressedToMe` a thread memory (below).
- **SlackEvent** **[done]**: decoded subset: `message` (incl. `message_changed`/`message_deleted`
  subtypes), `reaction_added`/`reaction_removed`, `app_mention`, `member_joined_channel`, inside an
  `EventCallback{event_id, team_id, api_app_id, authorizations, event_context}`. Other types are dropped.
- **Inbox**: per-subscription queue of `DeliveredEvent{eventId, eventTime, teamId, event}`.
- **Webhook** **[done]**: `id`, `owner`, `url`, `format = StandardWebhooks | GitHub`, sealed secret,
  `active`, `consecutiveFailures`.
- **WebhookDelivery** **[done]**: `(webhookId, eventId)` unique, `status = Pending | Succeeded |
  Dead`, `attempts`, `nextAttemptAt`, and an attempt log (`outcome = Delivered | Rejected |
  Unreachable | Blocked`, HTTP status, duration).
- **OutgoingMessage** **[done]**: `text? + blocks?` → `AttributedMessage` (footer last).

## 5. Layout

```
packages/
  slack/                     @slack-mcp/slack: the Slack client, no server knowledge (lint-enforced)
    codegen/                 generator: SDK declarations → Effect Schemas (generate.ts, model.ts, emit.ts, overrides.ts)
    src/web/**               generated: schemas.ts, one module per method family, index.ts — do not edit
    src/endpoint.ts          Endpoint.make / execute: form encoding, ok:false → typed errors
    src/error.ts             SlackUnauthorized | Forbidden | NotFound | InvalidRequest | RateLimited | ServerError | Refused | UnexpectedStatus
    src/credential.ts        Credential union + authorize
    src/SlackClient(Live).ts the transport: HttpClient + base url + credential
    src/rate-limit.ts        opt-in retryRateLimited (honours Retry-After)
    src/socket-mode.ts       Socket Mode over effect/socket
  server/                    @slack-mcp/server
    src/config/              YAML + secret tags, schema, ServerConfig service
    src/auth/                Principal, PassthroughAuth(Live), hosted identity (email, scopes); hosted: Auth, SlackOAuth [stub]
    src/http/                PrincipalMiddleware (401/403/429/502 before MCP), routes (health, secret claims)
    src/mcp/                 tool contracts, ToolsLive, subscription resource, McpLive
    src/events/              SlackEvent schemas, routing (subscription.ts), EventSource(Live), EventAuthorizations(Live)
    src/subscriptions/       Subscriptions(Live): registry, dedupe, fan-out, inbox, sinks, ending
    src/mentions/            @handle rewriting, MemberDirectory(Live)
    src/attribution/         footer injection
    src/signing/             HMAC: Standard Webhooks, GitHub, Slack request verification
    src/crypto/              SecretBox(Live): AES-256-GCM at rest
    src/webhook/             egress policy and pinned transport, Webhooks(Live), delivery state machine, DeliveryWorker
    src/storage/             the only importer of effect/sql (lint-enforced): SqlLive, migrations, WebhookStore(Live)
    src/runtime.ts, main.ts  composition
patches/                     pnpm patchedDependencies (effect, @effect/sql-sqlite-node), section 11
```

Platform seams (`node:*` allowed, listed in `vite.config.ts`): `main.ts` (`createServer`) and
`webhook/egress-transport.ts` (`node:dns` + undici, section 9).

### Slack client codegen **[done]**

Ported approach, own implementation. `codegen/generate.ts` loads the installed `@slack/web-api`
declarations and its `@slack/types` through `FileSystem`, compiles them with the TypeScript 6
compiler API on an in-memory host, walks the `Methods` class (325 methods), and emits Effect
Schemas for the methods listed in `overrides.ts` (now 9; `"all"` emits every one):

- each SDK named type becomes one schema; cycles are cut to `Schema.Json`;
- unions of object types merge into one struct (fields optional unless required in every member):
  requests stay permissive, Slack validates them, and responses never fail on a branch choice;
- `required` overrides mark response fields Slack always sends (the SDK marks all optional);
- `opaque`/`opaqueFields` keep Block Kit, attachments, files, and other rich subtrees as JSON;
- `token` is dropped from payloads (the transport authenticates);
- `pnpm generate` writes, `check:generated` (part of lint) fails on drift.

Requests are `application/x-www-form-urlencoded` with structured fields as JSON text, as Slack's
SDK sends them. `ok: false` answers become tagged errors by code; HTTP 429 becomes
`SlackRateLimited{retryAfterMillis}`.

## 6. MCP server

Effect's `effect/ai/McpServer`, Streamable HTTP at `/mcp` (`layerHttp`), protocols
`2026-07-28`, `2025-11-25`, `2025-06-18`, `2025-03-26` **[done]**. Tool handlers declare
`CurrentPrincipal` as a request dependency; `PrincipalMiddleware` (an `HttpRouter` middleware)
provides it, so authentication failures are HTTP answers with `WWW-Authenticate`, which MCP clients
need to start OAuth discovery. Tool failures are `ToolFailure{message, code}` results with Slack's
error code (`channel_not_found`, `missing_scope`) or the server's reason; they never contain
tokens, secrets, or payloads.

Tools **[done]**: `send_message`, `subscribe`, `list_subscriptions`, `unsubscribe`,
`webhooks_create`, `webhooks_list`, `webhooks_delete`, `webhooks_test`, `webhooks_deliveries`,
`webhooks_rotate_secret`.

Resources **[done]**: `slack://subscriptions/{id}` returns the subscription (with its status and
end reason) and the events since the last read, and extends an active subscription; only its owner
can read it.

### Pushing to clients **[done]**

- `2026-07-28`: `subscriptions/listen` with the subscription URIs (Effect, unchanged).
- `2025-03-26` … `2025-11-25` (sessionful): `resources/subscribe` to the URI, then a standalone
  `GET /mcp` SSE stream with `Mcp-Session-Id` carries `notifications/resources/updated` (and list
  changes). Effect's HTTP transport had neither, so `patches/effect@4.2.1.patch` adds them
  (section 11).

The same notification fires when a subscription ends; reading it then shows `status: "Ended"` and
`endedReason`.

## 7. Auth flows

### Passthrough **[done]**

```
client ──POST /mcp, Bearer xoxp, [X-Slack-App-Token]──▶ PrincipalMiddleware
  ├─ passthrough disabled ─────────────────────────────▶ 403
  ├─ RateLimiter: token key, client IP (token bucket) ──▶ 429 + Retry-After
  ├─ auth.test (cached 5 min; refusals 30 s) ───────────▶ 401 invalid_token | 502
  ├─ allowedApps vs app_id ─────────────────────────────▶ 403
  └─ CurrentPrincipal = Passthrough{…} ──▶ McpServer ──▶ tools run with the user's token
```

### Hosted [stub]

Better Auth with `@better-auth/oauth-provider`, `@better-auth/mcp` and `@better-auth/cimd`, on
Kysely's `NodeSqliteDialect` over the same SQLite file (shape of the deployer's `AuthLive`).
Slack OAuth is the only login: no passwords, no email sign-up. Done so far: the generated
`oauth.v2.access`, the `ClientSecret` credential, the identity helpers (sign-in scopes always add
`users:read` and `users:read.email`; the account email is the Slack address, else
`<user>@<team>.slack.invalid`), storage and encryption.

```
1. client → POST /mcp (no token) → 401, WWW-Authenticate: resource_metadata=…/.well-known/oauth-protected-resource
2. client → metadata → Better Auth authorization server; registers (DCR or CIMD); opens /authorize
3. Better Auth: no session → loginPage /login?app=<appId>
4. /login → 302 https://slack.com/oauth/v2/authorize?client_id&user_scope=<signInScopes>&state=<nonce>&redirect_uri=<publicUrl>/oauth/slack/callback
   (state row: nonce, app id, Better Auth continuation, expiry 10 min)
5. Slack → /oauth/slack/callback?code&state → oauth.v2.access (ClientSecret credential)
   → authed_user{id, access_token, scope, refresh_token?, expires_in?}, team{id}, enterprise?
   → users.info for the email (accountEmail)
6. find or create the Better Auth user linked to account (providerId "slack:<appId>", accountId "<team>:<user>");
   store the user token AES-GCM encrypted; create the Better Auth session; continue to consent
7. Better Auth consent → code → client exchanges for an access token (scope "mcp")
8. POST /mcp with that token → requireMcpAuth → HostedUser → decrypt the Slack token per call
```

Rotating tokens (`xoxe.`) are refreshed with `oauth.v2.access` (`grant_type=refresh_token`) when
`expires_in` says so. Revocation (`tokens_revoked`, `app_uninstalled` events) deletes the stored token.

## 8. Event pipeline

```
EventSource (one per feed) ─▶ decode EventCallback ─▶ dedupe(event_id) ─▶ authorize ─▶ route ─▶ sinks
  SocketMode{appToken} [done]                       (10k ids in memory)  (fan-out)    (memory)  ├─ inbox + ResourceUpdated [done]
  Http{appId}          [stub]                                                                    └─ webhook queue [done]
```

- **Socket Mode** **[done]** (`@slack-mcp/slack/socket-mode`): `apps.connections.open` with the
  app token → WebSocket (`effect/socket`) → ack every envelope (`{envelope_id}`) before handing it
  on → end on `disconnect` → reopen; transport failures retry with exponential backoff capped at
  30 s; Slack refusing the token ends the feed and its subscriptions (`FeedFailed`).
- **HTTP** [stub]: `POST /slack/events/:appId`, verify `X-Slack-Signature` (HMAC-SHA256 of
  `v0:ts:body`, 5-minute window, `Mac.verify`) **[done in signing]**, answer `url_verification`,
  publish to the app's feed. Socket Mode and HTTP are exclusive per app.
- **Fan-out by authorization** **[done]**: Slack lists one installation in `authorizations`. When a
  subscriber on the feed is not listed, `apps.event.authorizations.list` (app token,
  `authorizations:read`) fetches all of them for the event's `event_context`, cached 5 minutes per
  token and context. An event reaches only subscribers authorized for it; a failed lookup delivers
  to the listed ones only.
- **Routing** **[done]**: `route(target, filters, viewer, memory, event)`. Threads match the
  parent, replies, their edits and deletions, and reactions to the parent. `AddressedToMe` matches
  DMs, mentions, reactions to the subscriber's messages, and replies in threads the subscriber
  posted or was mentioned in since subscribing (500 threads remembered, oldest forgotten). The
  subscriber's own events are skipped unless `includeOwn`.
- **Sinks** **[done]**: `mcp` buffers events (200 per passthrough subscription, oldest dropped and
  counted) and sends `notifications/resources/updated`; `webhookId` queues `slack.<event type>`
  deliveries.
- **Ending** **[done]**: unsubscribe, idle expiry, or a failed feed ends a subscription. It stays
  readable for an hour as `Ended` with its reason, its URI gets an update notification, and its
  webhook gets `subscription.ended`.
- **Durable (hosted)**: the same routing over SQLite (`subscription`, `inbox_event`,
  `processed_event`), inbox replayed on `subscriptions/listen` or read; 1000 events and 24 h per
  subscription.

## 9. Webhooks **[done]**

Tools: `webhooks_create {url, format?}` → `{webhook, secret_claim_url, claim_expires_at}`,
`webhooks_list`, `webhooks_delete`, `webhooks_test` (queues `webhook.test`),
`webhooks_deliveries {webhook_id, limit?}` (deliveries with every attempt),
`webhooks_rotate_secret`. A subscription points at a webhook with `subscribe {…, webhook_id}`.

**Secret handling**: the server generates `whsec_` + 32 random bytes, seals it (AES-GCM, bound to
`webhook:secret:<id>`), and never returns it in a tool result. Tools return a claim URL
(`{publicUrl}/webhooks/{id}/secret?claim=<nonce>`, 15 minutes, single use; only the nonce's
SHA-256 is stored). Opening it shows the secret once with `cache-control: no-store`; a second open
answers 410. Rotation issues a new secret and claim.

**Body**: `{"type", "timestamp", "data"}` (Standard Webhooks' envelope). `slack.*` events carry
`{subscriptionId, eventId, eventTime, teamId, event}`; `subscription.ended` carries
`{subscriptionId, reason}`.

**Formats** (signing tested against each spec's vectors):

- Standard Webhooks (default): `webhook-id` (= event id, so retries and duplicate routes share it),
  `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256(secret bytes, id.timestamp.body)>`.
- GitHub: `X-Hub-Signature-256: sha256=<hex HMAC>`, `X-GitHub-Event: <type>`,
  `X-GitHub-Delivery: <delivery id>`.

**Delivery**: an SQLite queue. Publishing inserts `(webhook_id, event_id)` (unique: a redelivered
event or a second matching subscription is one delivery). A worker reads due rows every second
(20 at a time, 4 in parallel), signs at send time, POSTs with a 10 s timeout, and applies the
delivery state machine (`webhook/delivery.ts`, tested):

- 2xx: `Succeeded`; the webhook's consecutive-failure count resets.
- other status or network failure: retry after `initialDelaySeconds · 2^(attempt−1)`, capped at an
  hour, until `maxAttempts`, then `Dead`.
- egress refusal or an unreadable secret: `Dead` at once (a retry cannot help).
- 410 Gone, or `deactivateAfter` consecutive failed attempts: the webhook is deactivated and its
  pending deliveries die.

Every attempt is logged (outcome, status, duration, never the body).

**Egress / SSRF** **[done]**:

1. https only unless an `egress.allow` rule matching the host or address sets `allowHttp`.
2. Resolve DNS; an address that is private, loopback, link-local (including `169.254.169.254` and
   `fd00:ec2::254`), CGNAT, documentation, multicast, reserved, or an IPv4-mapped/NAT64 form of
   these is refused unless an allow rule matches. The first allowed address is used.
3. Connect to that address: undici's `connect.lookup` answers it, TLS SNI and `Host` stay the
   hostname, so a second DNS answer cannot redirect the request (`webhook/egress-transport.ts`).
4. No redirects are followed. Creation checks the target too, so a refused URL fails `webhooks_create`.

## 10. Storage

SQLite via `effect/sql` + `@effect/sql-sqlite-node` + `Migrator`, one file on a PVC; Better Auth
will use the same file through Kysely (WAL). Only `src/storage` imports `effect/sql`.

| Table                  | Status   | Columns (abridged)                                                                                                                                   |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webhook`              | **done** | `id`, `owner`, `url`, `format`, `secret` (sealed), `active`, `consecutive_failures`, `created_at`                                                    |
| `webhook_secret_claim` | **done** | `nonce_hash` PK, `webhook_id`, `expires_at`                                                                                                          |
| `webhook_delivery`     | **done** | `id`, `webhook_id`, `event_id`, `event_type`, `payload`, `status`, `attempts`, `next_attempt_at`; unique `(webhook_id, event_id)`; index on due rows |
| `webhook_attempt`      | **done** | `delivery_id`, `attempt`, `at`, `outcome`, `status`, `duration_ms`                                                                                   |
| Better Auth            |          | `user`, `session`, `account`, `verification`, `jwks`, `oauth_client`, `oauth_access_token`, `oauth_consent`                                          |
| `slack_oauth_state`    |          | `state` PK, `app_id`, `continuation`, `expires_at`                                                                                                   |
| `slack_installation`   |          | `user_id`, `app_id`, `team_id`, `enterprise_id`, `slack_user_id`, `scopes`, `token` / `refresh_token` (sealed), `expires_at`                         |
| `subscription`         |          | `id`, `owner`, `app_id`, `target`, `filters`, `sinks`, `status`, `expires_at`                                                                        |
| `inbox_event`          |          | `subscription_id`, `event_id`, `event`, `received_at`; pruned to 24 h and 1000 per subscription                                                      |
| `processed_event`      |          | `event_id` PK, `received_at` (dedupe window 24 h)                                                                                                    |

**At rest** **[done]**: `SecretBox`, AES-256-GCM (`effect/crypto/Aead`), key `server.encryptionKey`
(base64, 32 bytes), random 96-bit nonce per value, AAD = the value's context (`webhook:secret:<id>`),
stored as `v1:<nonce>:<ciphertext>` so the key can rotate. A malformed key fails startup.

## 11. Patched dependencies

Both are pinned exactly in the catalog, with a comment, because a patch applies to one release.

- **`effect@4.2.1`** (`patches/effect@4.2.1.patch`, **candidate upstream PR**): `McpServer`'s
  Streamable HTTP transport answered `GET /mcp` with 405 and advertised `resources.subscribe` only
  off HTTP. The patch adds the standalone GET SSE stream for sessionful sessions (unknown session →
  404, 15 s keep-alive comments) carrying `notifications/resources/updated` for the session's
  `resources/subscribe` URIs and list changes, and enables `resources/subscribe` over HTTP. About 60
  lines in `dist/ai/McpServer.js` and two in `dist/ai/internal/mcpRuntime.js`. t3code's Effect patch
  was reviewed first: it adds the 2026-07-28 Events extension and does not cover this.
- **`@effect/sql-sqlite-node@4.2.1`**: ported from agents-framework's 4.2.0 patch, still needed.
  A cached statement is shared, and `runValues` set its row mode around a yield, so another fiber
  could run it in the wrong mode. The mode is now set where the statement runs.

## 12. Deployment and packaging

- **Packaging** **[done]**: `vp pack` (tsdown) bundles the server and all dependencies into one
  `packages/server/dist/server.mjs` (~4 MB) that runs with `node` alone; `pack:exe` wraps it into a
  Node SEA single binary (`packages/server/build/server`, ~155 MB, Linux x64 in CI).
- **Image** **[done]**: the Dockerfile builds the bundle and ships only `server.mjs` on
  `node:26-slim`.
- One replica (SQLite), one pod. Flux in the cluster repo: `Deployment` (1 replica, `Recreate`),
  PVC for `/data`, `ConfigMap` with `config.yaml` at `/config`, `Secret`s mounted under
  `/run/secrets` for `!file` and exposed as env for `!env`, `Service` + ingress with TLS.
  Liveness/readiness: `GET /healthz`. Hosting (DNS, ingress, TLS) comes later.
- Alchemy: DNS record for the public host and the GitHub bits (repository secrets/variables, PR
  comments). The UI is only Better Auth's sign-in/consent pages and the Slack OAuth redirect.

## 13. CI and release

- **CI** **[done]** (`.github/workflows/ci.yml`): `mise` toolchain, `pnpm install --frozen-lockfile`,
  `pnpm check` (format, lint, type-check via effect-tsgo, generated-client drift, tests).
- **Nightly** **[done]**: every master push pushes `ghcr.io/<repo>:nightly` and
  `:x.y.z-nightly.<yyyymmdd>.<sha7>`, and uploads the bundle (`.mjs`) and the Linux x64 binary as a
  workflow artifact with the same version.
- **PR previews** (only with the `preview` label): build `:pr-<n>`; a kustomize overlay
  `previews/pr-<n>` committed to the cluster repo for Flux; an Alchemy `GitHubComment` keeps one
  sticky comment with the URL. Closing the PR or removing the label deletes the overlay and the tag.
- **Releases**: changesets. Merging changesets opens a "version packages" PR; merging it tags
  `vX.Y.Z`; the tag builds `:X.Y.Z` and `:latest` and attaches the bundle and binaries to the release.

## 14. Open questions

1. **`app_id` from `auth.test` for user tokens.** The allow-list relies on it. If Slack omits it
   for `xoxp` tokens, the allow-list cannot pass any token. Fallbacks: the Socket Mode `hello`
   frame's `connection_info.app_id` (needs the app token), or an allow-list by team.
2. **Passthrough lifetime.** `2026-07-28` is sessionless and Effect exposes no session-end hook, so
   passthrough subscriptions end on idle expiry, not on disconnect; per-token session caps need
   such a hook too.
3. **Passthrough webhooks** are stored (section 2). Acceptable, or should webhooks be hosted-only?
4. **Session binding.** A GET SSE stream is authorized by the bearer token and keyed by
   `Mcp-Session-Id`, not bound to the token that created the session. Notifications carry only
   URIs (reads are owner-checked), but binding sessions to principals would close the gap; it needs
   another small Effect hook.
5. **`authorizations:read`.** Fan-out needs this scope on the app token. Without it, events reach
   only the listed installation. Require it in passthrough, or document it as optional?
6. **`AddressedToMe` warm-up.** Thread memory starts empty, so replies in threads the subscriber
   joined before subscribing are missed until they post or are mentioned again. Backfill from
   `search.messages from:me` at subscribe time?
7. **Push extension.** t3code's Effect patch implements the MCP Events extension (webhook
   callbacks registered over MCP). Worth adopting alongside our webhooks once clients use it?
