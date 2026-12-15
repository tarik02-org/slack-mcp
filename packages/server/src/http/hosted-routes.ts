/**
 * Hosted sign-in over HTTP: Better Auth's routes and metadata, `/login` (to Slack OAuth), the Slack
 * OAuth callback, and the consent page. Slack OAuth is the only way in.
 */
import * as Credential from "@slack-mcp/slack/credential";
import { SlackClientLive } from "@slack-mcp/slack/client-live";
import * as OauthV2 from "@slack-mcp/slack/web/oauth-v2";
import * as Users from "@slack-mcp/slack/web/users";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Cookies from "effect/http/Cookies";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as UrlParams from "effect/http/UrlParams";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { HostedAuth } from "../auth/HostedAuth.ts";
import { accountEmail, signInScopes } from "../auth/hosted-identity.ts";
import { installationTokenContext } from "../auth/UserTokensLive.ts";
import { ServerConfig } from "../config/ServerConfig.ts";
import { SecretBox } from "../crypto/SecretBox.ts";
import { InstallationStore } from "../storage/InstallationStore.ts";

const stateLifetime = Duration.minutes(10);
const utf8 = new TextEncoder();

const page = (title: string, body: string, status = 200) =>
  HttpServerResponse.text(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>` +
      `<body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem">${body}</body>`,
    { status, contentType: "text/html; charset=utf-8", headers: { "cache-control": "no-store" } },
  );

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const failure = (message: string, status = 400) =>
  Effect.succeed(page("Sign-in failed", `<p>${escapeHtml(message)}</p>`, status));

/** The absolute URL of the current request, for Better Auth's web handler. */
const webRequest = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const web = yield* HttpServerRequest.toWeb(request);
  const url = new URL(request.url, config.server.publicUrl);
  return new Request(url, web);
});

const betterAuthRoute = Effect.gen(function* () {
  const hosted = yield* HostedAuth;
  if (!hosted.enabled) {
    return HttpServerResponse.empty({ status: 404 });
  }
  const response = yield* hosted.handler(yield* webRequest);
  return HttpServerResponse.fromWeb(response);
}).pipe(
  Effect.catchTags({
    RequestParseError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
    RouteNotFound: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
    InternalError: () => Effect.succeed(HttpServerResponse.empty({ status: 500 })),
    HostedAuthFailed: () => Effect.succeed(HttpServerResponse.text("sign-in failed", { status: 500 })),
  }),
);

const authorizationServerMetadata = Effect.gen(function* () {
  const hosted = yield* HostedAuth;
  if (!hosted.enabled) {
    return HttpServerResponse.empty({ status: 404 });
  }
  return HttpServerResponse.fromWeb(yield* hosted.authorizationServerMetadata(yield* webRequest));
}).pipe(
  Effect.catchTags({
    RequestParseError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
    RouteNotFound: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
    InternalError: () => Effect.succeed(HttpServerResponse.empty({ status: 500 })),
    HostedAuthFailed: () => Effect.succeed(HttpServerResponse.text("metadata unavailable", { status: 500 })),
  }),
);

/** `/login`: remembers the MCP authorization to resume, then sends the browser to Slack. */
const login = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const hosted = yield* HostedAuth;
  const store = yield* InstallationStore;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (!hosted.enabled) {
    return yield* failure("Hosted sign-in is not configured on this server.", 404);
  }
  const query = new URL(request.url, config.server.publicUrl).searchParams;
  const requested = query.get("app");
  const app = config.apps.find((candidate) => requested === null || candidate.id === requested);
  if (app === undefined) {
    return yield* failure("Unknown Slack app.");
  }
  query.delete("app");
  // The OAuth provider signs the authorization it sends here; that signed query resumes it afterwards.
  const continuation = query.has("sig") ? query.toString() : null;
  const state = Base64Url.encode(yield* random.randomBytes(32));
  const expiresAt = (yield* Clock.currentTimeMillis) + Duration.toMillis(stateLifetime);
  yield* store.putState(
    yield* digest.digestHex(Digest.sha256, utf8.encode(state)),
    { appId: app.id, continuation },
    expiresAt,
  );

  const authorize = new URL(config.server.slackAuthorizeUrl);
  authorize.searchParams.set("client_id", app.clientId);
  authorize.searchParams.set("user_scope", signInScopes(app.userScopes).join(","));
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("redirect_uri", new URL("/oauth/slack/callback", config.server.publicUrl).href);
  return HttpServerResponse.redirect(authorize.href, { status: 302, headers: { "cache-control": "no-store" } });
}).pipe(Effect.catchTag("StorageError", () => failure("Try again later.", 503)));

/** Slack's redirect: exchange the code, store the user token sealed, sign the user in, resume. */
const callback = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const hosted = yield* HostedAuth;
  const store = yield* InstallationStore;
  const box = yield* SecretBox;
  const digest = yield* Digest.Digest;
  const http = yield* HttpClient.HttpClient;
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (!hosted.enabled) {
    return yield* failure("Hosted sign-in is not configured on this server.", 404);
  }
  const query = new URL(request.url, config.server.publicUrl).searchParams;
  const code = query.get("code");
  const state = query.get("state");
  if (code === null || state === null) {
    return yield* failure(
      query.get("error") === null ? "Slack sent no authorization code." : "Slack sign-in was cancelled.",
    );
  }
  const now = yield* Clock.currentTimeMillis;
  const pending = yield* store.takeState(yield* digest.digestHex(Digest.sha256, utf8.encode(state)), now);
  const app = Option.isSome(pending)
    ? config.apps.find((candidate) => candidate.id === pending.value.appId)
    : undefined;
  if (Option.isNone(pending) || app === undefined) {
    return yield* failure("This sign-in link expired; start again.");
  }

  const slack = <A, E, R>(call: Effect.Effect<A, E, R>, credential: Credential.Credential) =>
    call.pipe(
      Effect.provide(SlackClientLive({ credential, apiUrl: config.server.slackApiUrl })),
      Effect.provideService(HttpClient.HttpClient, http),
    );
  const exchanged = yield* slack(
    OauthV2.access({
      client_id: app.clientId,
      client_secret: Redacted.value(app.clientSecret),
      code,
      redirect_uri: new URL("/oauth/slack/callback", config.server.publicUrl).href,
    }),
    Credential.Credential.ClientSecret({ clientId: app.clientId, clientSecret: app.clientSecret }),
  );
  const user = exchanged.authed_user;
  const teamId = exchanged.team?.id;
  if (user?.access_token === undefined || user.id === undefined || teamId === undefined) {
    return yield* failure("Slack granted no user token; the app needs user scopes.");
  }
  const token = Redacted.make(user.access_token);
  const profile = yield* slack(Users.info({ user: user.id }), Credential.Credential.UserToken({ token }));
  const email = profile.user.profile?.email;
  const identity = { teamId, userId: user.id };

  const signedIn = yield* hosted.signIn(
    {
      appId: app.id,
      teamId,
      slackUserId: user.id,
      email: accountEmail(identity, email),
      emailVerified: email !== undefined && email !== "",
      name: profile.user.profile?.real_name ?? profile.user.name ?? user.id,
      image: profile.user.profile?.image_72,
    },
    pending.value.continuation,
  );
  const context = installationTokenContext(app.id, teamId, user.id);
  yield* store.upsert({
    appId: app.id,
    teamId,
    slackUserId: user.id,
    userId: signedIn.userId,
    enterpriseId: exchanged.enterprise?.id ?? null,
    scopes: user.scope ?? "",
    sealedToken: yield* box.seal(token, context),
    sealedRefreshToken:
      user.refresh_token === undefined
        ? null
        : yield* box.seal(Redacted.make(user.refresh_token), `${context}:refresh`),
    expiresAt: user.expires_in === undefined ? null : now + user.expires_in * 1000,
    updatedAt: now,
  });

  const response =
    signedIn.redirectTo === null
      ? page("Signed in", "<p>Signed in with Slack. You can close this tab.</p>")
      : HttpServerResponse.redirect(signedIn.redirectTo, { status: 302 });
  // The session cookies Better Auth set, so the browser is signed in for the consent step.
  return HttpServerResponse.mergeCookies(
    HttpServerResponse.setHeader(response, "cache-control", "no-store"),
    Cookies.fromSetCookie(signedIn.setCookies),
  );
}).pipe(
  Effect.catchTags({
    SlackUnauthorized: () => failure("Slack refused the sign-in."),
    SlackForbidden: () => failure("Slack refused the sign-in."),
    SlackNotFound: () => failure("Slack refused the sign-in."),
    SlackInvalidRequest: (error) => failure(`Slack refused the sign-in (${error.code}).`),
    SlackRateLimited: () => failure("Slack is busy; try again.", 503),
    SlackServerError: () => failure("Slack is unavailable; try again.", 503),
    SlackRefused: (error) => failure(`Slack refused the sign-in (${error.code}).`),
    SlackUnexpectedStatus: () => failure("Slack is unavailable; try again.", 503),
    HttpClientError: () => failure("Slack is unreachable; try again.", 503),
    SchemaError: () => failure("Slack answered unexpectedly.", 502),
    StorageError: () => failure("Try again later.", 503),
    EncryptionUnavailable: () => failure("This server cannot store tokens (no encryption key).", 500),
    HostedAuthFailed: () => failure("Sign-in failed; try again.", 500),
  }),
);

/** The consent page Better Auth sends signed authorizations to. */
const consentPage = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const query = new URL(request.url, config.server.publicUrl).searchParams;
  const client = query.get("client_id") ?? "an application";
  const scopes = (query.get("scope") ?? "").split(" ").filter((scope) => scope !== "");
  const oauthQuery = escapeHtml(query.toString());
  const form = (accept: boolean, label: string) =>
    `<form method="post" style="display:inline"><input type="hidden" name="oauth_query" value="${oauthQuery}">` +
    `<input type="hidden" name="accept" value="${accept}"><button>${label}</button></form> `;
  return page(
    "Allow access",
    `<h1>Allow access to Slack?</h1><p><b>${escapeHtml(client)}</b> asks to act on Slack as you` +
      (scopes.length === 0 ? "." : ` (${scopes.map(escapeHtml).join(", ")}).`) +
      `</p>${form(true, "Allow")}${form(false, "Deny")}`,
  );
});

const consentAnswer = Effect.gen(function* () {
  const hosted = yield* HostedAuth;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const form = yield* request.urlParamsBody;
  const oauthQuery = UrlParams.getFirst(form, "oauth_query");
  if (Option.isNone(oauthQuery)) {
    return yield* failure("The consent form is incomplete.");
  }
  const accept = Option.getOrUndefined(UrlParams.getFirst(form, "accept")) === "true";
  const headers = new Headers();
  const cookie = request.headers["cookie"];
  if (cookie !== undefined) {
    headers.set("cookie", cookie);
  }
  headers.set("accept", "application/json");
  const next = yield* hosted.consent(headers, accept, oauthQuery.value);
  return HttpServerResponse.redirect(next, { status: 302 });
}).pipe(
  Effect.catchTags({
    HttpServerError: () => failure("The consent form is incomplete."),
    HostedAuthFailed: () => failure("Consent failed; sign in again.", 400),
  }),
);

export const HostedRoutesLive = Layer.mergeAll(
  HttpRouter.add("GET", "/api/auth/*", betterAuthRoute),
  HttpRouter.add("POST", "/api/auth/*", betterAuthRoute),
  HttpRouter.add("OPTIONS", "/api/auth/*", betterAuthRoute),
  HttpRouter.add("GET", "/.well-known/oauth-authorization-server", authorizationServerMetadata),
  HttpRouter.add("GET", "/.well-known/oauth-authorization-server/*", authorizationServerMetadata),
  HttpRouter.add("GET", "/.well-known/openid-configuration", betterAuthRoute),
  HttpRouter.add("GET", "/.well-known/oauth-protected-resource", betterAuthRoute),
  HttpRouter.add("GET", "/.well-known/oauth-protected-resource/*", betterAuthRoute),
  HttpRouter.add("GET", "/login", login),
  HttpRouter.add("GET", "/oauth/slack/callback", callback),
  HttpRouter.add("GET", "/consent", consentPage),
  HttpRouter.add("POST", "/consent", consentAnswer),
);
