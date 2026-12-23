# slack-mcp design

Our own Slack MCP server. It exists because Slack's official MCP (mcp.slack.com) limits message
formatting and cannot push events. Status markers: **[done]** is implemented, **[stub]** has a
route or type with a TODO, unmarked is designed only.

## 1. Requirements

### Parity with mcp.slack.com **[done, except drafts]**

Checked against the tool list mcp.slack.com serves with its widest scopes (27 tools; it trims the
list to the token's scopes). Our names drop the `slack_` prefix.

| Area      | Tools                                                                                                     | Slack methods                                                                                                                                         |
| --------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Search    | `search_messages`, `search_files`, `search_channels`, `search_users`, `search_emojis`                     | `search.messages`, `search.files`, `conversations.list`\*, `users.list`\*, `emoji.list`\*                                                             |
| Read      | `read_channel`, `read_thread`, `read_user`, `list_channel_members`, `list_user_channels`, `get_reactions` | `conversations.history`, `conversations.replies`, `users.info` + `users.profile.get`, `conversations.members`, `users.conversations`, `reactions.get` |
| Write     | `send_message`, `schedule_message`, `edit_message`, `delete_message`, `create_conversation`               | `chat.postMessage`, `chat.scheduleMessage`, `chat.update`, `chat.delete`, `conversations.create` + `invite` / `conversations.open`                    |
| Reactions | `add_reaction`, `remove_reaction`                                                                         | `reactions.add`, `reactions.remove`                                                                                                                   |
| Canvases  | `read_canvas`, `create_canvas`, `edit_canvas`                                                             | `canvases.getContent`, `canvases.create`, `canvases.edit`                                                                                             |
| Files     | `upload_file`, `read_file`                                                                                | `files.getUploadURLExternal` + upload + `files.completeUploadExternal`, `files.info`                                                                  |
| Lists     | `read_list`, `create_list`, `update_list`, `add_list_record`, `update_list_record`                        | `files.info` + `slackLists.items.list`, `slackLists.create`, `slackLists.update`, `slackLists.items.create`, `slackLists.items.update`                |

\* No search API exists for channels, users and emoji: `search_channels` pages `conversations.list`
(up to 10 pages) and matches name, topic and purpose; `search_users` matches the cached member
directory; `search_emojis` filters `emoji.list`, which lists custom emoji only (Unicode emoji go by
their usual names).

Mapping notes:

- Official `slack_search_public` / `slack_search_public_and_private` are one tool here:
  `search_messages` returns public channels only unless `include_private: true`. Slack's server uses
  the Real-time Search API, which scopes results natively (and offers semantic search on Business+);
  we use `search.messages` (keyword search over everything the token sees) and drop matches whose
  channel is private, a DM or a group DM (`search/visibility.ts`, tested). A filtered page can hold
  fewer than `count` matches; `filtered_out` says how many were dropped.
  Matches are compact by default (text, author, channel, `ts`, `thread_ts` from the permalink, permalink,
  file ids, plus mention names): Slack's own carry blocks, attachments and channel metadata, many times the
  text. `full: true` returns them whole.
- Official `slack_get_file_upload_url` + `slack_complete_file_upload` are one `upload_file`.
- `slack_create_conversation`: a `name` creates a channel (optionally private, inviting `users`);
  only `users` opens a DM or group DM.
- **Drafts (`slack_send_message_draft`) are not supported**: Slack has no public API for drafts. The
  only known route, the undocumented `drafts.create`, needs a browser session (`xoxc` token with the
  `d` cookie), which this server neither has nor should hold.
- Ours only: `edit_message`, `delete_message`, `remove_reaction`, subscriptions, webhooks.

A reply is `send_message` with `thread_ts`. Tool names use `snake_case` (some clients reject dots).
Read tools return messages as Slack sends them plus a `mentions` map (`U…` → display name).
`read_file` returns text content up to 512 KiB; `upload_file` takes text or base64 up to 50 MiB.

### Extras

- **Full mrkdwn and Block Kit** **[done]**: `text` is mrkdwn; `blocks` is passed through as JSON and
  validated by Slack. Text-only messages become `section` blocks (split at 3000 characters, at line
  breaks) so the footer can follow; `text` stays the notification fallback.
- **Forced attribution footer** **[done]**: every send, schedule and edit ends with
  `{"type":"context","block_id":"mcp_attribution_footer","elements":[{"type":"mrkdwn","text":"*Sent using* <app>"}]}`.
  A client block with that `block_id` is dropped, so it can be neither spoofed nor duplicated; a
  message holds at most 49 client blocks. The "Sent with" chip needs `mcp_app`, which only
  mcp.slack.com can set: out of scope.
  The text is the app's `attribution.footer` (default `*Sent using* {appName}`). A client may
  replace the text, never drop the footer, when `attribution.clientOverride` is on; it defaults to on
  when no `footer` is configured.
- **Client preferences** **[done]**: query parameters on the MCP URL, else `X-Slack-MCP-<Name>`
  headers: `tools=a,b` and `toolsets=reading,search` (the union of both), `read_only=1` (only tools
  annotated read-only), `attribution=<mrkdwn>`. Hidden tools leave `tools/list` and fail as unknown
  (`McpServer.visibility`); an unknown tool or toolset name answers 400.
- **Mention resolution** **[done]**: an `@handle` in `text` (outside code, not part of an email or an
  existing `<@U…>`) becomes `<@U…>` when exactly one member has that username or display name;
  otherwise it stays as written. Directory: `users.list`, cached 10 minutes per token.
- **Subscriptions** **[done]** (section 8), **webhooks** **[done]** (section 9).

## 2. Modes

Both run in one process; the bearer token decides.

|            | Passthrough (bring your own tokens)                                                                            | Hosted **[done]**                                                |
| ---------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Credential | `Authorization: Bearer xoxp-…` (also `xoxe.xoxp-…`), optional `X-Slack-App-Token: xapp-…`                      | Better Auth access token from the MCP OAuth flow (Slack sign-in) |
| Stored     | no credentials; subscriptions (ending on idle and on restart) and webhooks                                     | user, sealed Slack token, durable subscriptions, inbox, webhooks |
| Events     | the client's app token (Socket Mode) while subscribed, or the server's own feed when the app is configured     | the server's own feed per configured app (Socket Mode or HTTP)   |
| Limits     | `limits` (both modes): requests/s per identity and per client address; subscriptions and webhooks per identity | same                                                             |
| Admission  | `passthrough.allowedApps` (by `auth.test` `app_id`; empty allows any)                                          | the configured apps                                              |

**Transports** **[done]**:

- **HTTP, sessionful** (default): Streamable HTTP at `/mcp`, every protocol revision, sessions,
  pushes (`subscriptions/listen`, Events extension, `resources/subscribe` + GET SSE).
- **HTTP, stateless** (`server.stateless: true`): `McpServer.layerHttpRequestScoped`; each POST runs
  its own server, `2026-07-28` only, no sessions and no pushes. Subscriptions still work through
  `events/poll`, `resources/read` and webhooks; the event feeds, delivery worker and sweep still run in
  the process. For load balancers without stickiness; the step towards serverless (section 14).
- **stdio** (`slack-mcp stdio`): one passthrough user per process. `SLACK_USER_TOKEN` (and
  `SLACK_APP_TOKEN` for Socket Mode subscriptions); preferences from `SLACK_MCP_TOOLS`,
  `SLACK_MCP_TOOLSETS`, `SLACK_MCP_READ_ONLY`, `SLACK_MCP_ATTRIBUTION`. Without `SLACK_MCP_CONFIG`
  it runs on defaults with an in-memory database. No webhook tools (a webhook secret is claimed over
  HTTP); logs go to stderr.

**Ownership**: subscriptions and webhooks belong to the Slack identity
`slack:<team_id>:<user_id>:<app_id>` (`ownerKey`), not to a token, so the same person with a new
token, or signed in through hosted mode, keeps them.

**Webhook delivery in passthrough mode**: webhooks are regular, long-lived rows in every mode, but
a passthrough server holds no credentials. A webhook fed by passthrough subscriptions receives
events only while a session of its owner with an app token is connected (or while the app's
events reach the server through its own configured feed). Always-on delivery needs hosted mode:
stored credentials and a server-held socket. `webhooks_create` says so in its description and its
`delivery` field.

## 3. Configuration

Server settings live in one YAML file named by `SLACK_MCP_CONFIG` (default `config.yaml`); see
[`config.example.yaml`](../config.example.yaml). Secrets never appear in it, only references:

| Tag           | Meaning                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------ |
| `!env NAME`   | the environment variable; missing fails startup with `SecretUnavailable{EnvMissing, NAME}` |
| `!env? NAME`  | optional: missing removes the key (allowed only where the field is optional)               |
| `!file /path` | the file's contents, one trailing newline removed (Kubernetes secret mounts)               |

Loading **[done]**: parse YAML (tags → `SecretRef`), validate with references in place (errors can
only quote references), resolve through `Config`/`FileSystem`, decode again into `Redacted`.

```yaml
server: { publicUrl, host, port, database, slackApiUrl, slackAuthorizeUrl, encryptionKey: !env X, authSecret: !env Y }
apps:
  - id: A0CPGBNNY10
    name: Bob's agent
    clientId: "167637844023.12798396780034"
    clientSecret: !env BOB_AGENT_CLIENT_SECRET
    userScopes: [...] # users:read and users:read.email are always added
    events: { _tag: SocketMode, appToken: !file /run/secrets/bob-agent-xapp } # | { _tag: Http, signingSecret } | { _tag: None }
    attribution: { footer: "*Sent using* {appName}" }
limits: { requestsPerSecond: 5, addressRequestsPerSecond: 20, maxSubscriptions: 20, maxWebhooks: 20 }
passthrough: { enabled, allowedApps, attribution }
subscriptions: { backfillDays: 7, idleDays: 7 }
webhooks:
  { egress: { allow: [{ cidr | host, allowHttp }] }, retry: { maxAttempts, initialDelaySeconds, deactivateAfter } }
```

**Access** **[done]**: `access: { teams, users }` admits only the listed workspaces and Slack users
(empty lists do not restrict), in every mode: at Slack sign-in, before an account is created, and
on every MCP request (403 `access_denied`), so removing someone takes effect at once; stdio refuses
to start for an unlisted `SLACK_USER_TOKEN`.

**Token rotation** **[done]**: a hosted user's rotating token (`xoxe.xoxp-`, 12 hours) is refreshed
with `oauth.v2.access` (`grant_type=refresh_token`) when used within 5 minutes of expiry, one refresh
per user at a time (refresh tokens are single-use); the new pair is sealed and stored. If the refresh
fails, a token refreshed meanwhile by another process is used, else the current one while it lasts.

**Features** **[done]**: `features` turns parts off per deployment (all on by default).
`subscriptions: false` drops the subscription tools, resources and events and the feeds and sweep;
`webhooks: false` drops the webhook tools, the secret-claim route and the delivery worker (a
subscription asking for a webhook is refused); `socketMode: false` uses no Socket Mode, so only
configured HTTP-events apps feed subscriptions; `deniedTools` (tool or toolset names) are never
offered, whatever a client asks for. A configuration that needs what it turned off (an app with
events while subscriptions are off, a Socket Mode app while Socket Mode is off) fails to load, as do
unknown tool names.

**Rate limits** **[done]**: token buckets (Effect `RateLimiter`) per Slack identity on MCP requests
(`requestsPerSecond`; a new token does not reset it) and per client address on every route but
`/healthz`, `/metrics` and Slack's event deliveries (`addressRequestsPerSecond`; covers sign-in and
client registration). Over the limit: 429 with `Retry-After`. Behind a proxy,
`server.clientAddressHeader` names the header with the client's address. Towards Slack, a 429 with
`Retry-After` up to 5 s is waited out and retried (twice; the call did not run); a longer one reaches
the model as `ratelimited` with the wait.

`encryptionKey` (32 bytes, base64) is required for webhooks and hosted mode; `authSecret` (32+
random bytes) enables hosted mode together with at least one app. `slackApiUrl` and
`slackAuthorizeUrl` exist to run against a local fake Slack.

## 4. Domain model

- **SlackApp** (tenant): `id`, name, client credentials, `EventTransport = SocketMode{appToken} |
  Http{signingSecret} | None`, `AttributionPolicy{footer?, clientOverride?}`.
- **SlackIdentity**: `teamId`, `userId`, `enterpriseId`, `appId`, `appName`.
- **Principal**: `Passthrough{identity, userToken, appToken?, tokenKey}` | `HostedUser{identity,
  userId}` (Better Auth user). `ownerKey` is the identity (section 2); `tokenKey` (SHA-256) keys the
  passthrough identity cache.
- **Slack Web API** (`@distilled.cloud/slack`): typed Effect operations per Slack service,
  `Credentials` with `Redacted` tokens and `apiBaseUrl`, plus `packages/core/src/slack/` for
  Socket Mode, Prometheus call metrics, and narrow decoders for `unknown` item arrays.
- **Installation** (hosted): Better Auth user → app, team, Slack user, scopes, sealed token (and
  refresh token), expiry.
- **Subscription**: `mode = Passthrough | Hosted`, `target = Channel | Thread | Mentions |
  DirectMessages | AddressedToMe`, `filters{includeOwn}`, `sinks{mcp, webhookId}`, `status = Active |
  Ended{Expired | Unsubscribed | FeedFailed | Restarted}`, idle lifetime (renewed by reads; 1 h passthrough,
  `subscriptions.idleDays` hosted, default 7, which also caps requests), thread memory (`AddressedToMe`), read cursor.
- **SlackEvent**: `message` (incl. `message_changed`/`message_deleted`), `reaction_added`/`_removed`,
  `app_mention`, `member_joined_channel`, inside `EventCallback{event_id, team_id, api_app_id,
  authorizations, event_context}`. Other types are dropped.
- **Inbox**: per-subscription numbered events (`seq` is the cursor of resource reads, `events/poll`
  and `events/stream`).
- **Webhook**, **WebhookDelivery**, attempt log (section 9). **OutgoingMessage** → footer last.

## 5. Layout

```
packages/
  core/         @slack-mcp/core: the domain, runtime-agnostic (imports no runtime package; lint-enforced)
    src/slack/               @distilled.cloud/slack wiring (telemetry, credentials), Socket Mode, narrow decoders
    src/config/              YAML + secret tags, schema, ServerConfig
    src/auth/                Principal, PassthroughAuth, HostedAuth (Better Auth on AuthDatabase), UserTokens
    src/http/                PrincipalMiddleware, ClientPreferencesMiddleware, routes, hosted-routes
    src/mcp/                 McpLive / McpStatelessLive, registrations, preferences, telemetry, tools/*
    src/events/              SlackEvent, routing, backfill, EventSource (Socket Mode or none), EventAuthorizations
    src/subscriptions/       Subscriptions(Live): dedupe, fan-out, routing, sinks, ending; ingest, runFeeds, sweep
    src/webhook/             egress policy, delivery state machine, DeliveryWorker (tick), Webhooks
    src/storage/             repositories on SqlClient + SqlAtomic, migrations (each runtime runs them)
    src/observability/, src/mentions/, src/attribution/, src/signing/, src/crypto/, Background.ts, services.ts
  server/       @slack-mcp/server: the Node runtime — HTTP (sessionful or stateless) and stdio; SQLite,
                the pinned egress client, node:sqlite for Better Auth, background loops; SEA binaries, image
  worker/       @slack-mcp/worker: the request-scoped server for any fetch host — stateless MCP, fetch
                egress, Web Crypto, no Socket Mode; config from YAML text, migrations without transactions
  cloudflare/   @slack-mcp/cloudflare: the worker on Cloudflare via Alchemy (D1, cron, waitUntil); alchemy.run.ts
  ci/, infra/   CI steps (Effect CLI) and the preview comment (Alchemy)
patches/                     effect, @effect/sql-sqlite-node (section 11)
```

Platform seams (listed in `vite.config.ts`): `server/src/main.ts` (`createServer`),
`server/src/auth/AuthDatabaseNode.ts` (`node:sqlite`). Runtimes differ only in what they provide
under `ServicesLive`: `SqlClient` + `SqlAtomic` (a transaction, or a D1 batch), `AuthDatabase`,
`EgressClient`, `EventSource`, crypto, `Background` (fork, or `waitUntil`), and who runs
`runFeeds`, `sweep` and the delivery `tick` (loops in Node, cron and `waitUntil` on Workers).

### Slack client codegen **[done]**

`codegen/generate.ts` compiles the installed `@slack/web-api` declarations with the TypeScript 6
compiler API on an in-memory host, walks the `Methods` class (325 methods) and emits Effect
Schemas for the methods in `overrides.ts` (`"all"` emits every one). Named SDK types become
schemas (cycles cut to JSON); unions of objects merge into one permissive struct; `required`
overrides mark fields Slack always sends; `opaque`/`opaqueFields` keep Block Kit, attachments,
files and other rich subtrees as JSON; `token` is dropped from payloads. `pnpm generate` writes,
`check:generated` (in lint) fails on drift. Requests are form-encoded with structured fields as JSON
text; `ok: false` becomes a tagged error by code; 429 becomes `SlackRateLimited{retryAfterMillis}`.

## 6. MCP server

Effect's `McpServer`, Streamable HTTP at `/mcp`, protocols `2026-07-28`, `2025-11-25`,
`2025-06-18`, `2025-03-26`. Tool handlers read `CurrentPrincipal`, which `PrincipalMiddleware` (an
`HttpRouter` middleware) provides, so authentication failures are HTTP answers with
`WWW-Authenticate` for OAuth discovery. Tool failures are `ToolFailure{message, code}` with Slack's
error code or the server's reason, never tokens, secrets or payloads.

Tools **[done]**: the parity set (section 1), `subscribe`, `list_subscriptions`, `unsubscribe`, and
`webhooks_create|list|delete|test|deliveries|rotate_secret`. Each area is its own toolkit
(`mcp/tools/*.ts`); Slack calls go through `SlackCalls`, which picks the principal's token.

### Pushing to clients **[done]**

| Client                                        | Mechanism                                                                               |
| --------------------------------------------- | --------------------------------------------------------------------------------------- |
| `2026-07-28`                                  | `subscriptions/listen` on `slack://subscriptions/{id}` (Effect)                         |
| `2026-07-28` with the Events extension        | event `slack.subscription {subscription_id}`: `events/poll` and `events/stream` (patch) |
| `2025-03-26` … `2025-11-25` (sessionful HTTP) | `resources/subscribe`, then the standalone `GET /mcp` SSE stream (patch)                |
| any                                           | `resources/read` of the URI; webhooks                                                   |

**Session binding** **[done]**: an HTTP session belongs to the Slack identity that opened it
(`McpServer.HttpSessionOwner`, set by the middleware). POST, GET SSE and DELETE with another
identity's credentials get the same 404 as an unknown session.

## 7. Auth flows

### Passthrough **[done]**

```
client ──POST /mcp, Bearer xoxp, [X-Slack-App-Token]──▶ PrincipalMiddleware
  ├─ passthrough disabled ─────────────────────────────▶ 403
  ├─ RateLimiter: token key, client IP (token bucket) ──▶ 429 + Retry-After
  ├─ auth.test (cached 5 min; refusals 30 s) ───────────▶ 401 invalid_token | 502
  ├─ allowedApps vs app_id ─────────────────────────────▶ 403
  └─ CurrentPrincipal = Passthrough{…}, session owner = identity ──▶ McpServer
```

### Hosted **[done]**

Better Auth (`@better-auth/oauth-provider` via `mcp()`, `@better-auth/cimd`, `jwt()`) on Kysely's
`NodeSqliteDialect` over the same SQLite file; Better Auth migrates its own tables at startup.
Slack OAuth is the only sign-in (no passwords, no email sign-up): the `slack-sign-in` plugin
endpoint (server-only) finds the account `slack:<app id>` / `<team>:<user>`, else links a user with
the same Slack-reported email, else creates one, then starts the session.

```
1. client → POST /mcp (no token) → 401, WWW-Authenticate: resource_metadata=…/.well-known/oauth-protected-resource/mcp
2. client → metadata → registers (DCR, or CIMD) → GET /api/auth/oauth2/authorize (PKCE, resource=<publicUrl>/mcp)
3. no session → 302 /login?<signed authorization query>
4. /login stores sha256(state) → {app, signed query} (10 min) → 302 slack.com/oauth/v2/authorize?client_id&user_scope=<app scopes + users:read,users:read.email>&state&redirect_uri
5. /oauth/slack/callback → oauth.v2.access (client id + secret) → authed_user token → users.info (email, name, image)
6. slack-sign-in with the signed query: session cookie set, the OAuth provider resumes the authorization → /consent
7. /consent (server-rendered, escaped) → POST /consent → oauth2/consent → client redirect with code
8. client → POST /api/auth/oauth2/token → JWT access token (scope mcp, audience <publicUrl>/mcp)
9. POST /mcp → requireMcpAuth (signature, issuer, audience, expiry, scope) → latest installation of the
   user → HostedUser → the sealed Slack token, opened per call
```

The account email is the Slack address when the workspace shares it, else
`<user>@<team>.slack.invalid`. The user token is sealed with `SecretBox`, bound to
`installation:token:<app>:<team>:<user>`. Not yet: refreshing rotating (`xoxe.`) tokens before they
expire, and deleting installations on `tokens_revoked`/`app_uninstalled`.

## 8. Event pipeline **[done]**

```
feeds ─▶ decode EventCallback ─▶ dedupe (processed_event, 24 h) ─▶ candidates ─▶ authorize ─▶ route ─▶ sinks
  app:<id>   server-held, per configured app: Socket Mode (app token) or HTTP (/slack/events/:appId)
  client:<h> a passthrough client's app token, while its subscriptions live
```

- **Socket Mode**: `apps.connections.open` → WebSocket → ack every envelope → reconnect on
  `disconnect`, backoff capped at 30 s; a refused token ends the client feed and its subscriptions
  (`FeedFailed`); server-held feeds restart every 30 s.
- **HTTP Events API**: `POST /slack/events/:appId` for apps with `events: { _tag: Http }`; verifies
  `X-Slack-Signature` (HMAC-SHA256 of `v0:ts:body`, 5-minute window, constant-time `Mac.verify`),
  answers `url_verification`, publishes callbacks to the app's feed. Unsigned or stale → 401.
- **Candidates**: active subscriptions of the event's app and team (passthrough subscriptions whose
  `auth.test` reported no app id are matched by their feed).
- **Fan-out by authorization**: Slack lists one installation in `authorizations`; when a candidate's
  user is not listed, `apps.event.authorizations.list` (feed's app token, `authorizations:read`)
  fetches all of them for the `event_context`, cached 5 minutes. A failed lookup, or a feed without
  an app token (HTTP), delivers to the listed users only.
- **Routing**: `route(target, filters, viewer, memory, event)`; `AddressedToMe` matches DMs, mentions,
  reactions to the subscriber's messages, and replies in threads they posted or were mentioned in
  (500 remembered). **Backfill**: at subscribe time, `search.messages "from:<@me> after:<date>"`
  (`subscriptions.backfillDays`, default 7, up to 300 messages) seeds the threads; without
  `search:read` it starts empty.
- **Sinks**: `mcp` appends to the inbox (1000 per subscription, 24 h), notifies the URI, and feeds
  live Events-extension streams; `webhookId` queues `slack.<type>` deliveries.
- **Ending**: unsubscribe, idle expiry (passthrough), feed failure, or a restart (passthrough
  subscriptions cannot be fed again without the client's token). An ended subscription stays
  readable for an hour with its reason, notifies its URI, ends its streams, and sends
  `subscription.ended` to its webhook.

## 9. Webhooks **[done]**

Tools: `webhooks_create {url, format?, secret?}` → `{webhook, secret_claim_url?, claim_expires_at?, delivery}`,
`webhooks_list`, `webhooks_delete`, `webhooks_test`, `webhooks_deliveries`,
`webhooks_rotate_secret {webhook_id, secret?}` → `{secret_claim_url?, claim_expires_at?}`.
A subscription points at one with `subscribe {…, webhook_id}`.

- **Secret**: `whsec_` + 32 random bytes, sealed (`webhook:secret:<id>`), never in a tool result. A
  one-time claim URL (`/webhooks/{id}/secret?claim=<nonce>`, 15 minutes, only the nonce's hash
  stored) shows it once (`cache-control: no-store`); a second open answers 410. A caller may pass its
  own `secret` instead (`whsec_<base64>`, or any non-empty text for GitHub): sealed the same way, with
  no claim URL. Replacing a secret voids earlier claims.
- **Body**: `{"type", "timestamp", "data"}`; `slack.*` carry `{subscriptionId, eventId, eventTime,
  teamId, event}`, `subscription.ended` carries `{subscriptionId, reason}`.
- **Formats** (tested against each spec's vectors): Standard Webhooks (`webhook-id` = event id,
  `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC>`), or GitHub (`X-Hub-Signature-256`,
  `X-GitHub-Event`, `X-GitHub-Delivery`).
- **Delivery**: SQLite queue, unique `(webhook_id, event_id)`; a worker reads due rows every second,
  signs at send time, POSTs with a 10 s timeout, and applies the tested state machine: 2xx succeeds
  and resets the failure count; other answers and network errors retry after
  `initialDelaySeconds · 2^(n−1)` (capped at an hour) until `maxAttempts`; an egress refusal or an
  unreadable secret dies at once; 410, or `deactivateAfter` consecutive failures, deactivates the
  webhook and kills its queue. Every attempt is logged (outcome, status, duration).
- **Egress / SSRF**: https unless an allow rule sets `allowHttp`; private, loopback, link-local
  (incl. metadata), CGNAT, documentation, multicast, reserved and mapped forms refused unless an
  allow rule matches; ranges from `ipaddr.js`; the undici
  dispatcher's `connect.lookup` resolves with Effect `Dns` and connects only to admitted addresses, no
  redirects; checked at creation too. Signatures are HMAC-SHA256 on Effect `Mac`, pinned by each format's published test vectors.

## 10. Storage **[done]**

SQLite via `effect/sql` + `@effect/sql-sqlite-node` + `Migrator`, one file on a PVC; Better Auth
uses the same file through Kysely (WAL) and migrates its own tables. Only `src/storage` imports
`effect/sql`.

| Table                                     | Columns (abridged)                                                                                                                            |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `webhook`, `webhook_secret_claim`         | owner, url, format, sealed secret, active, consecutive failures; claim nonce hash and expiry                                                  |
| `webhook_delivery`, `webhook_attempt`     | unique `(webhook_id, event_id)`, status, attempts, next attempt; outcome, status, duration per attempt                                        |
| `subscription`                            | owner, mode, app/team/user, target, filters, sinks, status, end reason, lifetime, expiry, memory, read cursor, next seq                       |
| `inbox_event`, `processed_event`          | `(subscription_id, seq)`, event id, event JSON, received at; event ids seen in the last 24 h                                                  |
| `slack_installation`, `slack_oauth_state` | `(app_id, team_id, slack_user_id)` → Better Auth user, scopes, sealed token and refresh token, expiry; state hash → app, signed query, expiry |
| Better Auth                               | `user`, `session`, `account`, `verification`, `jwks`, `oauthClient`, `oauthAccessToken`, `oauthRefreshToken`, `oauthConsent`, …               |

**At rest**: `SecretBox`, AES-256-GCM, key `server.encryptionKey`, random nonce per value, AAD = the
value's context, stored as `v1:<nonce>:<ciphertext>`. A malformed key fails startup.

## 11. Patched dependencies

Pinned exactly in the catalog, with a comment: a patch applies to one release.

- **`effect@4.2.1`** (`patches/effect@4.2.1.patch`):
  - **MCP Events extension (SEP-3415)**, ported unchanged from
    [pingdotgg/t3code](https://github.com/pingdotgg/t3code) `patches/effect@4.2.0.patch` (credited in
    the patched files): `McpServer.event`/`registerEvent`, `events/list|poll|stream`, and
    `layerEventWebhooks` (`events/subscribe`). We register `slack.subscription` with poll and stream;
    `events/subscribe` webhooks are not enabled (our own webhooks cover it, open question 4).
  - **Candidate upstream PR**: the standalone GET SSE stream for sessionful HTTP sessions (unknown
    session → 404, 15 s keep-alives) carrying `notifications/resources/updated` for
    `resources/subscribe` URIs and list changes; `resources/subscribe` enabled over HTTP.
  - **Candidate upstream PR**: `McpServer.HttpSessionOwner`, a request-context reference recorded
    when a session opens; later requests on the session from another owner get 404.
  - **Candidate upstream PR**: `Migrator.make` accepts `transactional?: boolean` and defaults
    `driver === "d1"` to non-transactional, so D1 runs Effect's migrator without `BEGIN`/`COMMIT`
    and records each migration after it succeeds.
- **`@effect/sql-sqlite-node@4.2.1`**: ported from agents-framework's 4.2.0 patch, still needed: a
  cached statement's row mode is set where it runs, not around a yield.

### Observability **[done]**

`observability` in the config, all optional; both exporters are Effect's own (`effect/observability`),
no OpenTelemetry SDK.

- **Logs**: `logLevel` (default Info), `logFormat` `pretty` | `json` | `logfmt`. Levels: Error for our
  faults (with the full cause), Warn for the outside world's (unreachable webhook, Slack down, bad
  signature), Info for lifecycle (start, feeds, Socket Mode connected, subscriptions and webhooks
  created/ended, sign-ins), Debug for per-request flow (tool calls, deliveries, refusals, rate-limit
  retries), Trace for per-call detail (Slack API calls, events, envelopes, principals). Logs carry
  ids, never tokens, message text or webhook URLs (host only).
- **OTLP** (`otlp.endpoint`, `headers` as secrets): traces (every `Effect.fn` span), logs and
  metrics; console logging stays.
- **Prometheus** (`prometheus.path`, default `/metrics`, optional bearer `token`) on the main port.
- **Metrics**: `slack_mcp_tool_calls_total{tool,outcome}` and `_tool_call_duration_seconds`;
  `slack_api_calls_total{method,outcome}` (outcome `ok` or Slack's error code) and duration;
  `slack_mcp_events_received_total{transport}`, `_events_routed_total{sink}`;
  `slack_mcp_subscriptions_active`, `_subscriptions_ended_total{reason}`;
  `slack_mcp_webhook_deliveries_total{outcome}`, duration, `_webhooks_deactivated_total`;
  `slack_mcp_auth_failures_total{reason}`.

## 12. Deployment and packaging

- **Packaging** **[done]**: `vp pack` bundles the server and every dependency into one
  `dist/server.mjs` (~6.7 MB; Better Auth's lazily loaded dialects are inlined) that runs with
  `node`; `pack:exe` wraps it into a Node SEA single binary (`build/server`, Linux x64 in CI).
- **Image** **[done]**: the bundle the workflows already build (`vp pack`, handed over as an artifact) and the official `node` binary (with `libatomic`, which distroless/cc lacks) from the digest-pinned `node:26.13.1-slim`, on `gcr.io/distroless/cc-debian13:nonroot`. Not the SEA binary: its injected ELF layout is refused by some kernels' loaders (Oracle UEK 6.12 on aarch64 answers "exec format error"; it runs through `ld-linux`). No install or build inside Docker; per-arch stages only copy, so multi-arch needs no QEMU. Locally: `pnpm --filter @slack-mcp/server run pack`, then `docker build .`. The database path must be on a writable volume (e.g. `/data`).
- **Cloudflare Workers** **[done, run locally only]**: `packages/cloudflare` is an Alchemy
  Effect-native Worker (`Cloudflare.Worker`) and its stack (`alchemy.run.ts`): a D1 database
  (`Cloudflare.D1.Database`, used through Alchemy's deferred `D1Layer` SQL client and by Better
  Auth), `Cloudflare.Workers.cron("* * * * *")` for the sweep and retries, `Cloudflare.waitUntil` for
  work after a response. `SLACK_MCP_CONFIG` holds the YAML; the Worker binds it and every variable
  it reads with `!env` as secrets at deploy. `pnpm --filter @slack-mcp/cloudflare run dev` runs it
  on local workerd (`alchemy dev`); `run deploy` needs a Cloudflare profile. State is local
  (`.alchemy/`) like the preview stack; production wants `Cloudflare.state()`. D1 migrations run in
  the Worker on the first event, statement by statement (D1 has no transactions). Not yet in CI.
- Planned (no manifests in this repo yet): one replica (SQLite), one pod via Flux: `Deployment` (`Recreate`), PVC for `/data`, `ConfigMap`
  with `config.yaml`, `Secret`s as files (`!file`) and env (`!env`), `GET /healthz` probes. Hosting
  (DNS, ingress, TLS, Alchemy) comes later.

## 13. CI and release **[done; needs a GitHub remote to run]**

Workflows in `.github/workflows/`, each job with its own least-privilege `permissions` (workflow
default `{}`), named steps, actions pinned to full commit SHAs (version in a comment), runners to OS versions. Shared setup is the composite action
`.github/actions/setup` (mise toolchain from `mise.toml`, cached pnpm store, `pnpm install`, optionally `--filter`ed);
anything longer than a line or two is a subcommand of `packages/ci`, an Effect CLI that talks to the GitHub REST
API over `HttpClient` (tags through the refs API, releases, assets, GHCR versions) with no `gh`, `git` or `jq`. `vp check`
formats the YAML too.

| Workflow      | Trigger                                  | Does                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`      | PRs, master                              | `pnpm check`, `actionlint`                                                                                                                                                                                                                                                                                                                                                              |
| `nightly.yml` | master push                              | image `:nightly` + `:x.y.z-nightly.<date>.<sha7>`; bundle + linux-x64/arm64 binaries as an artifact; the `nightly` prerelease (tag moved to the commit, assets replaced) so binaries download without signing in                                                                                                                                                                        |
| `release.yml` | master push                              | changesets/action keeps a "release: version packages" PR (bump + `CHANGELOG.md`); once merged, `ci tag-release` tags `vX.Y.Z`, then the same run builds binaries (linux x64/arm64 cross-built, darwin-arm64 on a macOS runner so it is code-signed), the multi-arch image `:X.Y.Z` + `:latest`, and the GitHub Release with the changelog section and the bundle and binaries as assets |
| `preview.yml` | PR events, only with the `preview` label | image `:pr-<n>`, bundle + linux-x64 binary as an artifact, the sticky comment; teardown on close or label removal                                                                                                                                                                                                                                                                       |

**Versioning**: changesets on `@slack-mcp/server`; the infra package is ignored. Run `pnpm changeset` per user-facing change. 0.0.0 never tags; the
pending `first-release` changeset makes 0.1.0. The release is built in the workflow that tags it,
because tags pushed with `GITHUB_TOKEN` trigger no workflows.

**Previews**:

- Deployment: none yet; the image and binaries are built, and running the preview waits for
  hosting (TODO in the workflow).
- Sticky comment: the Alchemy program `packages/infra/src/preview.run.ts` (Alchemy v2,
  `@alchemy.run/github` `Comment`), stage `pr-<n>`, deployed with `alchemy deploy` and destroyed
  with `alchemy destroy`. It shows the image tag, the artifact link, the run, and (later) the URL.
- **Alchemy state**: Alchemy's local state (`packages/infra/.alchemy/`), carried between runs with
  `actions/cache` (`alchemy-preview-pr-<n>-<run id>`, restored by prefix), deleted with
  `gh cache delete` on teardown. A cache evicted after 7 idle days means the next run posts a new
  comment (the old one stays). Move to a bucket state store (`alchemy/State` `BucketState`) when
  hosting brings a bucket.
- Teardown: `alchemy destroy`, delete the `pr-<n>` image version from GHCR
  (`ci delete-preview-image`); deleting the running preview waits for hosting.
- Fork PRs get a read-only token, so previews work for branches of this repository only.

## 14. Not yet done

Cross-checked against the brief and every later round.

- **Hosting**: DNS (Alchemy), ingress, TLS, deployment manifests and running previews, the
  preview URL in the sticky comment, the bucket state store for Alchemy.
- **Hosted tokens**: deleting installations on
  `tokens_revoked`/`app_uninstalled`; choosing the installation when a user signed in through
  several apps (the most recent acts).
- **Rate limits**: the limiter's store is in memory (one process; per isolate on Workers). Several
  Node replicas want Effect's Redis store; Workers want Cloudflare's rate-limit binding.
- **Events**: the ported extension's `events/subscribe` (callbacks over MCP) is not enabled;
  `subscriptions/listen` notifies but does not replay the inbox (clients read the resource or poll);
  HTTP-transport apps have no app token, so their events fan out to the listed installation only.
- **Parity**: message drafts (no public API; section 1). Search is `search.messages` filtered for the
  public-only mode, not the Real-time Search API, so no semantic search.
- **Serverless**: Workers has no pushes (no sessions; Durable Objects would hold them), no Socket Mode,
  and the rate limiter and passthrough limits are per isolate. Webhook first attempts run under
  `waitUntil` after the request; retries and the sweep wait for the next minute's cron.
- **stdio**: preferences come from the environment only (no command-line flags); no webhook tools.
- **Binaries**: no darwin-x64 or Windows builds; macOS binaries are ad-hoc signed, not notarized.
- **Upstream**: the GET SSE and session-owner patches are written as candidate Effect PRs but not
  filed.
- **Verification**: everything ran against a local fake Slack (HTTP and Socket Mode) and the
  workflows only passed `actionlint`; nothing has run against real Slack or on GitHub Actions yet.
  Done and checked: config tags, attribution footer, mentions (both ways), webhooks (signing,
  egress, delivery, claims), events (Socket Mode, HTTP, fan-out, dedupe, backfill), passthrough
  and hosted auth, session binding, packaging (bundle, SEA, image), and both patches.

## 15. Open questions

1. **`app_id` from `auth.test` for user tokens.** The passthrough allow-list and app matching rely
   on it; without it, passthrough subscriptions are matched by their feed only.
2. **Rotating tokens and revocation (hosted).** Refresh `xoxe.` tokens with `oauth.v2.access` before
   expiry, and drop installations on `tokens_revoked`/`app_uninstalled`: needed before production.
3. **Which installation acts.** A hosted user signed in through several apps acts through the most
   recently used installation; should the MCP token pin one app?
4. **`events/subscribe` webhooks.** The ported extension can deliver to callback URLs given over MCP,
   but needs an `HttpClient` pinned like our egress client. Enable it, or keep our webhooks only?
5. **Passthrough subscriptions in SQLite.** They are stored (event bodies included) until idle
   expiry plus an hour, like hosted ones. Fine, or keep passthrough inboxes in memory?
6. **Consent.** Every client sees the consent page once per grant; skip it for CIMD clients from
   trusted hosts?
