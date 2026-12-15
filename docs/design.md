# slack-mcp design

Our own Slack MCP server. It exists because Slack's official MCP (mcp.slack.com) limits message
formatting and cannot push events. Status markers: **[done]** is implemented, **[stub]** has a
route or type with a TODO, unmarked is designed only.

## 1. Requirements

### Parity with mcp.slack.com **[done]**

| Area      | Tools                                                                | Slack methods                                                                        |
| --------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Search    | `search_messages`, `search_files`, `search_channels`, `search_users` | `search.messages`, `search.files`, `conversations.list`\*, `users.list`\*            |
| Read      | `read_channel`, `read_thread`, `read_user`                           | `conversations.history`, `conversations.replies`, `users.info`, `users.profile.get`  |
| Write     | `send_message`, `schedule_message`, `edit_message`, `delete_message` | `chat.postMessage`, `chat.scheduleMessage`, `chat.update`, `chat.delete`             |
| Reactions | `add_reaction`, `remove_reaction`                                    | `reactions.add`, `reactions.remove`                                                  |
| Canvases  | `read_canvas`, `create_canvas`, `edit_canvas`                        | `canvases.getContent`, `canvases.create`, `canvases.edit`                            |
| Files     | `upload_file`, `read_file`                                           | `files.getUploadURLExternal` + upload + `files.completeUploadExternal`, `files.info` |

\* No search API exists for channels and users: `search_channels` pages `conversations.list` (up to
10 pages) and matches name, topic and purpose; `search_users` matches the cached member directory.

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
- **Mention resolution** **[done]**: an `@handle` in `text` (outside code, not part of an email or an
  existing `<@U…>`) becomes `<@U…>` when exactly one member has that username or display name;
  otherwise it stays as written. Directory: `users.list`, cached 10 minutes per token.
- **Subscriptions** **[done]** (section 8), **webhooks** **[done]** (section 9).

## 2. Modes

Both run in one process; the bearer token decides.

|            | Passthrough (bring your own tokens)                                                                        | Hosted **[done]**                                                |
| ---------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Credential | `Authorization: Bearer xoxp-…` (also `xoxe.xoxp-…`), optional `X-Slack-App-Token: xapp-…`                  | Better Auth access token from the MCP OAuth flow (Slack sign-in) |
| Stored     | no credentials; subscriptions (ending on idle and on restart) and webhooks                                 | user, sealed Slack token, durable subscriptions, inbox, webhooks |
| Events     | the client's app token (Socket Mode) while subscribed, or the server's own feed when the app is configured | the server's own feed per configured app (Socket Mode or HTTP)   |
| Limits     | per token and per IP: requests/s; subscriptions per identity; one Socket Mode connection per app token     | subscriptions per identity                                       |
| Admission  | `passthrough.allowedApps` (by `auth.test` `app_id`; empty allows any)                                      | the configured apps                                              |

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
    name: Агєнтура Тараса
    clientId: "167637844023.12798396780034"
    clientSecret: !env APP_AGENTURA_CLIENT_SECRET
    userScopes: [...] # users:read and users:read.email are always added
    events: { _tag: SocketMode, appToken: !file /run/secrets/agentura-xapp } # | { _tag: Http, signingSecret } | { _tag: None }
    attribution: { footer: "*Sent using* {appName}" }
passthrough: { enabled, allowedApps, limits: { requestsPerSecond, maxSockets, maxSubscriptions, maxSessions } }
subscriptions: { backfillDays: 7 }
webhooks:
  { egress: { allow: [{ cidr | host, allowHttp }] }, retry: { maxAttempts, initialDelaySeconds, deactivateAfter } }
```

`encryptionKey` (32 bytes, base64) is required for webhooks and hosted mode; `authSecret` (32+
random bytes) enables hosted mode together with at least one app. `slackApiUrl` and
`slackAuthorizeUrl` exist to run against a local fake Slack.

## 4. Domain model

- **SlackApp** (tenant): `id`, name, client credentials, `EventTransport = SocketMode{appToken} |
  Http{signingSecret} | None`, `AttributionPolicy{footer}`.
- **SlackIdentity**: `teamId`, `userId`, `enterpriseId`, `appId`, `appName`.
- **Principal**: `Passthrough{identity, userToken, appToken?, tokenKey}` | `HostedUser{identity,
  userId}` (Better Auth user). `ownerKey` is the identity (section 2); `tokenKey` (SHA-256) keys rate
  limits only.
- **Credential** (`@slack-mcp/slack/credential`): `UserToken | BotToken | AppToken | ClientSecret`,
  `authorize(credential)` as one exhaustive request transform.
- **Installation** (hosted): Better Auth user → app, team, Slack user, scopes, sealed token (and
  refresh token), expiry.
- **Subscription**: `mode = Passthrough | Hosted`, `target = Channel | Thread | Mentions |
  DirectMessages | AddressedToMe`, `filters{includeOwn}`, `sinks{mcp, webhookId}`, `status = Active |
  Ended{Expired | Unsubscribed | FeedFailed | Restarted}`, idle lifetime (passthrough, optional in
  hosted), thread memory (`AddressedToMe`), read cursor.
- **SlackEvent**: `message` (incl. `message_changed`/`message_deleted`), `reaction_added`/`_removed`,
  `app_mention`, `member_joined_channel`, inside `EventCallback{event_id, team_id, api_app_id,
  authorizations, event_context}`. Other types are dropped.
- **Inbox**: per-subscription numbered events (`seq` is the cursor of resource reads, `events/poll`
  and `events/stream`).
- **Webhook**, **WebhookDelivery**, attempt log (section 9). **OutgoingMessage** → footer last.

## 5. Layout

```
packages/
  slack/                     @slack-mcp/slack: the Slack client, no server knowledge (lint-enforced)
    codegen/                 SDK declarations → Effect Schemas; overrides.ts lists the 26 emitted methods
    src/web/**               generated — do not edit
    src/endpoint.ts, error.ts, credential.ts, SlackClient(Live).ts, rate-limit.ts, socket-mode.ts
  server/                    @slack-mcp/server
    src/config/              YAML + secret tags, schema, ServerConfig
    src/auth/                Principal, PassthroughAuth, HostedAuth (Better Auth), UserTokens, hosted identity
                             better-auth.ts: platform seam (node:sqlite for Kysely), slack-sign-in plugin
    src/http/                PrincipalMiddleware, routes (health, secret claims, Events API), hosted-routes
    src/mcp/                 McpLive, SubscriptionEvents (resource + Events extension), tools/*
    src/events/              SlackEvent, routing, backfill, EventSource, EventAuthorizations
    src/subscriptions/       Subscriptions(Live): feeds, dedupe, fan-out, routing, sinks, ending, sweep
    src/mentions/            @handle rewriting, MemberDirectory
    src/attribution/, src/signing/, src/crypto/ (SecretBox), src/webhook/ (egress, delivery, worker)
    src/storage/             the only importer of effect/sql: SqlLive, migrations, Webhook/Subscription/Installation stores
patches/                     effect, @effect/sql-sqlite-node (section 11)
```

Platform seams (listed in `vite.config.ts`): `main.ts` (`createServer`),
`webhook/egress-transport.ts` (`node:dns` + undici), `auth/better-auth.ts` (`node:sqlite`).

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

Tools: `webhooks_create {url, format?}` → `{webhook, secret_claim_url, claim_expires_at, delivery}`,
`webhooks_list`, `webhooks_delete`, `webhooks_test`, `webhooks_deliveries`, `webhooks_rotate_secret`.
A subscription points at one with `subscribe {…, webhook_id}`.

- **Secret**: `whsec_` + 32 random bytes, sealed (`webhook:secret:<id>`), never in a tool result. A
  one-time claim URL (`/webhooks/{id}/secret?claim=<nonce>`, 15 minutes, only the nonce's hash
  stored) shows it once (`cache-control: no-store`); a second open answers 410.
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
  allow rule matches; the connection goes to the checked address (undici `connect.lookup`), no
  redirects; checked at creation too.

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
- **`@effect/sql-sqlite-node@4.2.1`**: ported from agents-framework's 4.2.0 patch, still needed: a
  cached statement's row mode is set where it runs, not around a yield.

## 12. Deployment and packaging

- **Packaging** **[done]**: `vp pack` bundles the server and every dependency into one
  `dist/server.mjs` (~6.7 MB; Better Auth's lazily loaded dialects are inlined) that runs with
  `node`; `pack:exe` wraps it into a Node SEA single binary (`build/server`, Linux x64 in CI).
- **Image** **[done]**: the Dockerfile builds the bundle and ships only `server.mjs` on `node:26-slim`.
- One replica (SQLite), one pod via Flux: `Deployment` (`Recreate`), PVC for `/data`, `ConfigMap`
  with `config.yaml`, `Secret`s as files (`!file`) and env (`!env`), `GET /healthz` probes. Hosting
  (DNS, ingress, TLS, Alchemy) comes later.

## 13. CI and release

- **CI** **[done]**: `mise`, `pnpm install --frozen-lockfile`, `pnpm check`.
- **Nightly** **[done]**: master pushes publish `ghcr.io/<repo>:nightly` and
  `:x.y.z-nightly.<yyyymmdd>.<sha7>`, plus the bundle and the Linux x64 binary as an artifact.
- **PR previews** (with the `preview` label) and **releases** via changesets: designed, not built.

## 14. Open questions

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
