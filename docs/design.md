# slack-mcp design

Our own Slack MCP server. It exists because Slack's official MCP (mcp.slack.com) limits message
formatting and cannot push events. Status markers: **[done]** is in the first slice, **[stub]**
has a route or type with a TODO, unmarked is designed only.

## 1. Requirements

### Parity with mcp.slack.com

| Area      | Tools                                                                           | Slack methods                                                                       |
| --------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Search    | `search_messages`, `search_files`, `search_channels`, `search_users`            | `search.messages`, `search.files`, `conversations.list`_, `users.list`_             |
| Read      | `read_channel`, `read_thread`, `read_user`                                      | `conversations.history`, `conversations.replies`, `users.info`, `users.profile.get` |
| Write     | `send_message` **[done]**, `schedule_message`, `edit_message`, `delete_message` | `chat.postMessage`, `chat.scheduleMessage`, `chat.update`, `chat.delete`            |
| Reactions | `add_reaction`, `remove_reaction`                                               | `reactions.add`, `reactions.remove`                                                 |
| Canvases  | `read_canvas`, `create_canvas`, `edit_canvas`                                   | `files.info` + download, `canvases.create`, `canvases.edit`                         |
| Files     | `upload_file`, `read_file`                                                      | `files.getUploadURLExternal`, `files.completeUploadExternal`, `files.info`          |

\* No search API exists for channels and users: the server pages the list once per token, caches it
for minutes, and matches names locally.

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
- **Mention resolution**: outgoing, `@handle` and `@email` in `text` become `<@U…>` only when the
  match is unique (`users.list` cache, `users.lookupByEmail`); otherwise the tool fails and lists
  candidates. Incoming, read tools return `<@U…>` with a `mentions` map of id → display name.
- **Subscriptions** to a channel, a thread **[done]**, mentions, or DMs, delivered as MCP
  notifications (section 8).
- **Webhooks** (hosted mode, section 9).

## 2. Modes

Both run in one process; the bearer token decides.

|            | Passthrough (bring your own tokens)                                                                                                                                  | Hosted                                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Credential | `Authorization: Bearer xoxp-…` (also `xoxe.xoxp-…`), optional `X-Slack-App-Token: xapp-…`                                                                            | Better Auth access token from the MCP OAuth flow            |
| Stored     | nothing                                                                                                                                                              | user, encrypted Slack token, subscriptions, inbox, webhooks |
| Events     | only while subscribed, idle subscriptions end after 1 h; Socket Mode with the client's app token                                                                     | durable; per configured app (Socket Mode, HTTP, or none)    |
| Delivery   | MCP notifications + resource reads                                                                                                                                   | MCP notifications, inbox replay, webhooks                   |
| Limits     | per token and per client IP: requests/s **[done]**; subscriptions per token **[done]**; sockets per app token (one shared connection) **[done]**; sessions per token | per user                                                    |
| Admission  | `passthrough.allowedApps` (by `auth.test` `app_id`; empty allows any) **[done]**                                                                                     | the configured apps                                         |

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
    userScopes: [...]
    events: { _tag: SocketMode, appToken: !file /run/secrets/agentura-xapp } # | { _tag: Http, signingSecret } | { _tag: None }
    attribution: { footer: "*Sent using* {appName}" }
passthrough:
  {
    enabled: true,
    allowedApps: [],
    limits: { requestsPerSecond, maxSockets, maxSubscriptions, maxSessions },
    attribution: { ... },
  }
webhooks:
  { egress: { allow: [{ cidr | host, allowHttp }] }, retry: { maxAttempts, initialDelaySeconds, deactivateAfter } }
```

`server.slackApiUrl` exists to run the server against a local fake Slack.

## 4. Domain model

- **SlackApp** (tenant): `id` (app id), name, client credentials, `EventTransport =
  SocketMode{appToken} | Http{signingSecret} | None`, `AttributionPolicy{footer}`.
- **Workspace**: `teamId`, `enterpriseId`.
- **SlackIdentity**: `teamId`, `userId`, `enterpriseId`, `appId`, `appName` (from `auth.test` or OAuth).
- **Principal** **[done]**: `Passthrough{identity, userToken, appToken?, tokenKey}` |
  `HostedUser{identity, userId}`. `tokenKey` is the SHA-256 of the token, used for limits and
  ownership so the token itself is never a key or a log field.
- **Credential** **[done]** (`@slack-mcp/slack/credential`): `UserToken | BotToken | AppToken`,
  with `authorize(credential)` as an exhaustive request transform.
- **Subscription**: `target = Channel{channel} | Thread{channel, threadTs} | Mentions |
  DirectMessages` **[done]**, `filters{includeOwn}` **[done]**, `lifetime = Session{idle 1 h} |
  Durable{expiresAt}`, `sinks = McpNotification | Webhook{id}`.
- **SlackEvent** **[done]**: decoded subset: `message` (incl. `message_changed`/`message_deleted`
  subtypes), `reaction_added`/`reaction_removed`, `app_mention`, `member_joined_channel`, inside an
  `EventCallback{event_id, team_id, api_app_id, authorizations}`. Other types are dropped.
- **Inbox**: per-subscription queue of `DeliveredEvent{eventId, eventTime, teamId, event}`.
- **Webhook**: `url`, `format = StandardWebhooks | GitHub`, source (`subscriptionId` or filters),
  encrypted secret, `active`, `consecutiveFailures`.
- **WebhookDelivery**: `(webhookId, eventId)` unique, status, attempts, next attempt, last result.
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
    src/auth/                Principal, PassthroughAuth(Live); hosted: Auth (Better Auth), SlackOAuth
    src/http/                PrincipalMiddleware (401/403/429/502 before MCP), routes
    src/mcp/                 tool contracts, ToolsLive, subscription resource, McpLive
    src/events/              SlackEvent schemas, subscription matching, EventSource(Live)
    src/subscriptions/       Subscriptions(Live): registry, dedupe, inbox, notifications
    src/attribution/         footer injection
    src/signing/             HMAC: Standard Webhooks, GitHub, Slack request verification
    src/webhook/             egress policy; delivery queue and worker
    src/storage/             the only importer of effect/sql (lint-enforced): migrations, repositories, crypto at rest
    src/runtime.ts, main.ts  composition; main.ts is the only node:* seam (createServer)
```

### Slack client codegen **[done]**

Ported approach, own implementation. `codegen/generate.ts` loads the installed `@slack/web-api`
declarations and its `@slack/types` through `FileSystem`, compiles them with the TypeScript 6
compiler API on an in-memory host, walks the `Methods` class (325 methods), and emits Effect
Schemas for the methods listed in `overrides.ts` (`"all"` emits every one):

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
error code (`channel_not_found`, `missing_scope`) and never contain tokens or payloads.

Resources: `slack://subscriptions/{id}` **[done]** returns the events since the last read and
extends the subscription; only its owner can read it.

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
Slack OAuth is the only login: no passwords, no email sign-up.

```
1. client → POST /mcp (no token) → 401, WWW-Authenticate: resource_metadata=…/.well-known/oauth-protected-resource
2. client → metadata → Better Auth authorization server; registers (DCR or CIMD); opens /authorize
3. Better Auth: no session → loginPage /login?app=<appId>
4. /login → 302 https://slack.com/oauth/v2/authorize?client_id&user_scope=<app.userScopes>&state=<nonce>&redirect_uri=<publicUrl>/oauth/slack/callback
   (state row: nonce, app id, Better Auth continuation, expiry 10 min)
5. Slack → /oauth/slack/callback?code&state → oauth.v2.access (client id + secret over HttpClient)
   → authed_user{id, access_token, scope, refresh_token?, expires_in?}, team{id}, enterprise?
6. find or create the Better Auth user linked to account (providerId "slack:<appId>", accountId "<team>:<user>");
   store the user token AES-GCM encrypted; create the Better Auth session; continue to consent
7. Better Auth consent → code → client exchanges for an access token (scope "mcp")
8. POST /mcp with that token → requireMcpAuth → HostedUser → decrypt the Slack token per call
```

Rotating tokens (`xoxe.`) are refreshed with `oauth.v2.access` (`grant_type=refresh_token`) when
`expires_in` says so. Revocation (`tokens_revoked`, `app_uninstalled` events) deletes the stored token.

## 8. Event pipeline

```
EventSource (one per feed) ──▶ decode EventCallback ──▶ dedupe(event_id) ──▶ route ──▶ sinks
  SocketMode{appToken} [done]                               (10k ids in memory;   ├─ inbox + MCP ResourceUpdated [done]
  Http{appId}         [stub]                                 SQLite in hosted)     └─ webhook deliveries
```

- **Socket Mode** **[done]** (`@slack-mcp/slack/socket-mode`): `apps.connections.open` with the
  app token → WebSocket (`effect/socket`) → ack every envelope (`{envelope_id}`) before handing it
  on → end on `disconnect` → reopen; transport failures retry with exponential backoff capped at
  30 s; Slack refusing the token ends the feed.
- **HTTP** [stub]: `POST /slack/events/:appId`, verify `X-Slack-Signature` (HMAC-SHA256 of
  `v0:ts:body`, 5-minute window, `Mac.verify`) **[done in signing]**, answer `url_verification`,
  publish to the app's feed. Socket Mode and HTTP are exclusive per app: Slack stops HTTP delivery
  while Socket Mode is on, so the config picks one.
- **Routing**: a subscription receives an event when its feed and team match and
  `matches(target, filters, viewer, event)` holds **[done]**. Threads match the parent, replies,
  their edits and deletions, and reactions to the parent. The subscriber's own events are skipped
  unless `includeOwn`.
- **User-scope events** (hosted): apps subscribe to events on behalf of users (`user_events`).
  Slack lists one entry in `authorizations`; an event visible to several of our users is routed to
  each subscription whose owner is in `authorizations` or, for channel events, who is a member
  (checked at subscribe time and on `member_left_channel`).
- **Delivery to MCP**: the inbox holds 200 events per passthrough subscription (oldest dropped and
  counted), 1000 and 24 h in hosted mode. Each arrival sends `notifications/resources/updated` for
  the subscription's URI. Clients receive it through `2026-07-28` `subscriptions/listen`;
  `resources/read` returns and clears the buffer.

## 9. Webhooks (hosted)

Tools: `webhooks_create {url, subscription_id | filters, format}` → `{id, secret_claim_url}`,
`webhooks_list`, `webhooks_delete`, `webhooks_test` (sends a `webhook.test` event),
`webhooks_deliveries {id, limit}`.

**Secret handling (decision)**: the server generates the secret (`whsec_` + 32 random bytes) and
never returns it in a tool result, which would put it into the chat transcript. `webhooks_create`
returns a one-time claim URL (`{publicUrl}/webhooks/{id}/secret?claim=<nonce>`, 15 minutes, single
use, same signed-in user) that shows the secret once. `webhooks_rotate_secret` issues a new one.

**Formats** **[done in signing, tested against each spec's vectors]**:

- Standard Webhooks (default): `webhook-id` (= event id), `webhook-timestamp`,
  `webhook-signature: v1,<base64 HMAC-SHA256(secret bytes, id.timestamp.body)>`.
- GitHub: `X-Hub-Signature-256: sha256=<hex HMAC>`, `X-GitHub-Event: slack.<type>`,
  `X-GitHub-Delivery: <delivery id>`.

**Delivery**: a durable SQLite queue. Routing inserts `(webhook_id, event_id)` rows (unique, so a
redelivered event is idempotent; the receiver dedupes by `webhook-id`). A worker claims due rows,
POSTs with a 10 s timeout, treats 2xx as success, retries others and network errors with
exponential backoff from `initialDelaySeconds` up to `maxAttempts`, and deactivates a webhook after
`deactivateAfter` consecutive failed deliveries. Every attempt is logged (status, duration, error
class, never the body).

**Egress / SSRF** **[policy done and tested; pinned connection designed]**:

1. https only unless an `egress.allow` rule matching the host or address sets `allowHttp`.
2. Resolve DNS; reject the target if any address is private, loopback, link-local (including
   `169.254.169.254` and `fd00:ec2::254`), CGNAT, documentation, multicast, reserved, or an
   IPv4-mapped/NAT64 form of these, unless an allow rule matches.
3. Connect to the checked address (undici `connect.lookup` returning it; TLS SNI and `Host` stay
   the hostname), so a second DNS answer cannot redirect the request. This is the one webhook
   platform seam (`node:dns` + undici), listed in `vite.config.ts` when it lands.
4. No redirects are followed.

## 10. Storage (hosted)

SQLite via `effect/sql` + `@effect/sql-sqlite-node` + `Migrator`, one file on a PVC; Better Auth
uses the same file through Kysely (WAL). Only `src/storage` imports `effect/sql`.

| Table                  | Columns (abridged)                                                                                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Better Auth            | `user`, `session`, `account`, `verification`, `jwks`, `oauth_client`, `oauth_access_token`, `oauth_consent`                                                                                          |
| `slack_oauth_state`    | `state` PK, `app_id`, `continuation`, `expires_at`                                                                                                                                                   |
| `slack_installation`   | `id`, `user_id` → user, `app_id`, `team_id`, `enterprise_id`, `slack_user_id`, `scopes`, `token` (ciphertext), `refresh_token` (ciphertext), `expires_at`; unique `(app_id, team_id, slack_user_id)` |
| `subscription`         | `id`, `user_id`, `app_id`, `target` JSON, `filters` JSON, `expires_at`, `created_at`                                                                                                                 |
| `inbox_event`          | `subscription_id`, `event_id`, `event` JSON, `received_at`; PK `(subscription_id, event_id)`; pruned to 24 h and 1000 per subscription                                                               |
| `processed_event`      | `event_id` PK, `app_id`, `received_at` (dedupe window 24 h)                                                                                                                                          |
| `webhook`              | `id`, `user_id`, `url`, `format`, `subscription_id` / `filters`, `secret` (ciphertext), `active`, `consecutive_failures`                                                                             |
| `webhook_secret_claim` | `nonce` PK, `webhook_id`, `expires_at`, `claimed_at`                                                                                                                                                 |
| `webhook_delivery`     | `id`, `webhook_id`, `event_id`, `status`, `attempt`, `next_attempt_at`, `last_status`, `last_error`; unique `(webhook_id, event_id)`                                                                 |

**At rest**: AES-256-GCM (`effect/crypto/Aead`), key `server.encryptionKey` (base64, 32 bytes),
random 96-bit nonce per value, AAD = `table:column:row id`, stored as `v1:<nonce>:<ciphertext>` so
the key can rotate. In memory secrets are `Redacted`; errors carry ids and codes, never values.

`@effect/sql-sqlite-node` 4.2.1 still has the statement-cache race that agents-framework patches
(`runValues` toggles `setReturnArrays` on a shared cached statement around a yield). Port that
patch through `patchedDependencies` when storage lands, unless a newer release fixes it.

## 11. Deployment

- One replica (SQLite), one pod, image from this repo's `Dockerfile` (Node runs the TypeScript
  sources; workspace packages stay outside `node_modules`, where Node refuses to strip types).
- Flux in the cluster repo: `Deployment` (1 replica, `Recreate`), PVC for `/data`, `ConfigMap` with
  `config.yaml` at `/config`, `Secret`s mounted under `/run/secrets` for `!file` and exposed as env
  for `!env`, `Service` + ingress with TLS. Liveness/readiness: `GET /healthz`.
- Alchemy: DNS record for the public host and the GitHub bits (repository secrets/variables, PR
  comments). The UI is only Better Auth's sign-in/consent pages and the Slack OAuth redirect.

## 12. CI and release

- **CI** **[done]** (`.github/workflows/ci.yml`): `mise` toolchain, `pnpm install --frozen-lockfile`,
  `pnpm check` (format, lint, type-check via effect-tsgo, generated-client drift, tests). Plain shell
  steps; move to an Effect script once there is real logic.
- **Nightly** **[done]**: every master push pushes `ghcr.io/<repo>:nightly` and
  `:x.y.z-nightly.<yyyymmdd>.<sha7>`.
- **PR previews** (only with the `preview` label): build `:pr-<n>`; a kustomize overlay
  `previews/pr-<n>` (namespace `slack-mcp-pr-<n>`, host `pr-<n>.<domain>`, own PVC) committed to the
  cluster repo for Flux; an Alchemy `GitHubComment` keeps one sticky comment with the URL. Closing
  the PR or removing the label deletes the overlay and the image tag.
- **Releases**: changesets. Merging changesets opens a "version packages" PR; merging it tags
  `vX.Y.Z`; the tag builds `:X.Y.Z` and `:latest`.

## 13. Open questions

1. **Push over HTTP for today's clients.** Effect's `layerHttp` has no standalone GET SSE stream,
   and it disables legacy `resources/subscribe` over HTTP. So `notifications/resources/updated`
   reaches only `2026-07-28` clients (`subscriptions/listen`); `2025-*` clients over HTTP have to
   poll the resource. Options: accept it (with webhooks for push), patch Effect to add the GET SSE
   stream for sessionful revisions, or offer a stdio entry point for local passthrough use.
2. **`app_id` from `auth.test` for user tokens.** The allow-list relies on it. If Slack omits it
   for `xoxp` tokens, the allow-list cannot pass any token. Fallbacks: the Socket Mode `hello`
   frame's `connection_info.app_id` (needs the app token), or an allow-list by team instead.
3. **Passthrough lifetime.** `2026-07-28` is sessionless and Effect exposes no session-end hook,
   so passthrough subscriptions end after 1 h without a read (not when the client disconnects).
   Per-token session caps (`maxSessions`) need a hook too; today only Effect's global cap applies.
4. **Better Auth identity.** Better Auth wants an email. Either request `users:read.email` and use
   the real address, or synthesize `<user>@<team>.slack.invalid`.
5. **Fan-out of user-scope events.** `authorizations` lists one installation;
   `apps.event.authorizations.list` gives all of them but costs a call per event context. Cache it,
   or rely on membership checks?
6. **Webhook secret delivery.** One-time claim URL (chosen) vs. an MCP resource the client reads
   (still lands in the model's context in many clients) vs. caller-supplied secrets.
7. **Image shape.** Ship workspace sources (now) or bundle with `vp pack` (smaller image, one file)?
8. **Mention resolution.** Rewrite `@name` only on a unique match (designed), or require `<@U…>`?
9. **Hosting details.** DNS provider for Alchemy, ingress controller and TLS issuer in the cluster.
