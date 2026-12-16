/**
 * Hosted sign-in over HTTP: Better Auth's routes and metadata, `/login` (to Slack OAuth), the Slack
 * OAuth callback, and the consent page. Slack OAuth is the only way in.
 */
import * as Oauth from "@distilled.cloud/slack/oauth";
import * as Users from "@distilled.cloud/slack/users";
import * as Cause from "effect/Cause";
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
import type * as Redacted from "effect/Redacted";

import { admitted } from "../auth/access.ts";
import { HostedAuth } from "../auth/HostedAuth.ts";
import { accountEmail, signInScopes } from "../auth/hosted-identity.ts";
import { installationTokenContext } from "../auth/UserTokensLive.ts";
import { ServerConfig } from "../config/ServerConfig.ts";
import { SecretBox } from "../crypto/SecretBox.ts";
import { asRedacted, emptyToken, provideSlack } from "../slack/client.ts";
import { decodeSlackUser } from "../slack/shapes.ts";
import { InstallationStore } from "../storage/InstallationStore.ts";
import { consentPage as renderConsent, failurePage, signedInPage } from "./pages.ts";

const stateLifetime = Duration.minutes(10);
const utf8 = new TextEncoder();

const failure = (message: string, status = 400) => Effect.succeed(failurePage(message, status));

/** The failure page, after logging the error behind it: an error when the server is at fault (5xx), else a warning. */
const failed =
  (message: string, status = 400) =>
  (error: Cause.YieldableError) =>
    (status >= 500 ? Effect.logError : Effect.logWarning)(`sign-in failed: ${message}`, Cause.fail(error)).pipe(
      Effect.andThen(failure(message, status)),
    );

/** An empty answer with `status`, after logging the error behind it. */
const failedEmpty = (status: number) => (error: Cause.YieldableError) =>
  Effect.logError("auth route failed", Cause.fail(error)).pipe(Effect.as(HttpServerResponse.empty({ status })));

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
    InternalError: failedEmpty(500),
    HostedAuthFailed: failedEmpty(500),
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
    InternalError: failedEmpty(500),
    HostedAuthFailed: failedEmpty(500),
  }),
);

const protectedResourceMetadata = Effect.gen(function* () {
  const hosted = yield* HostedAuth;
  if (!hosted.enabled) {
    return HttpServerResponse.empty({ status: 404 });
  }
  return HttpServerResponse.fromWeb(yield* hosted.protectedResourceMetadata(yield* webRequest));
}).pipe(
  Effect.catchTags({
    RequestParseError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
    RouteNotFound: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
    InternalError: failedEmpty(500),
    HostedAuthFailed: failedEmpty(500),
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
}).pipe(Effect.catchTag("StorageError", failed("Try again later.", 503)));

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

  const slack = <A, E, R>(call: Effect.Effect<A, E, R>, token: Redacted.Redacted) =>
    call.pipe(provideSlack({ token, apiUrl: config.server.slackApiUrl, http }));
  const exchanged = yield* slack(
    Oauth.v2Access({
      client_id: app.clientId,
      client_secret: app.clientSecret,
      code,
      redirect_uri: new URL("/oauth/slack/callback", config.server.publicUrl).href,
    }),
    emptyToken,
  );
  const user = exchanged.authed_user;
  const teamId = exchanged.team?.id;
  if (user?.access_token === undefined || teamId === undefined) {
    return yield* failure("Slack granted no user token; the app needs user scopes.");
  }
  if (!admitted(config.access, { teamId, userId: user.id })) {
    yield* Effect.logWarning("sign-in refused by access").pipe(Effect.annotateLogs({ team: teamId, user: user.id }));
    return yield* failure("This server is not open to your Slack account.", 403);
  }
  const token = asRedacted(user.access_token);
  const info = yield* slack(Users.usersInfo({ user: user.id }), token);
  const profile = Option.getOrUndefined(decodeSlackUser(info.user));
  const email = profile?.profile?.email;
  const identity = { teamId, userId: user.id };

  const signedIn = yield* hosted.signIn(
    {
      appId: app.id,
      teamId,
      slackUserId: user.id,
      email: accountEmail(identity, email),
      emailVerified: email !== undefined && email !== "",
      name: profile?.profile?.real_name ?? profile?.name ?? user.id,
      image: profile?.profile?.image_72,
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
      user.refresh_token === undefined ? null : yield* box.seal(asRedacted(user.refresh_token), `${context}:refresh`),
    expiresAt: user.expires_in === undefined ? null : now + user.expires_in * 1000,
    updatedAt: now,
  });
  yield* Effect.logInfo("user signed in with Slack").pipe(
    Effect.annotateLogs({ app: app.id, team: teamId, user: user.id, rotating: user.refresh_token !== undefined }),
  );

  const response =
    signedIn.redirectTo === null ? signedInPage() : HttpServerResponse.redirect(signedIn.redirectTo, { status: 302 });
  // The session cookies Better Auth set, so the browser is signed in for the consent step.
  return HttpServerResponse.mergeCookies(
    HttpServerResponse.setHeader(response, "cache-control", "no-store"),
    Cookies.fromSetCookie(signedIn.setCookies),
  );
}).pipe(
  Effect.catchTags({
    Unauthorized: failed("Slack refused the sign-in."),
    Forbidden: failed("Slack refused the sign-in."),
    NotFound: failed("Slack refused the sign-in."),
    BadRequest: failed("Slack refused the sign-in."),
    Conflict: failed("Slack refused the sign-in."),
    Locked: failed("Slack is busy; try again.", 503),
    UnprocessableEntity: failed("Slack refused the sign-in."),
    SlackError: (error) => failed(`Slack refused the sign-in (${error.code}).`)(error),
    SlackRateLimited: failed("Slack is busy; try again.", 503),
    TooManyRequests: failed("Slack is busy; try again.", 503),
    InternalServerError: failed("Slack is unavailable; try again.", 503),
    BadGateway: failed("Slack is unavailable; try again.", 503),
    ServiceUnavailable: failed("Slack is unavailable; try again.", 503),
    GatewayTimeout: failed("Slack is unavailable; try again.", 503),
    SlackHttpError: failed("Slack is unavailable; try again.", 503),
    HttpClientError: failed("Slack is unreachable; try again.", 503),
    SlackParseError: (error) =>
      Effect.logError("sign-in failed: Slack answered unexpectedly", Cause.fail(error)).pipe(
        Effect.andThen(failure("Slack answered unexpectedly.", 502)),
      ),
    InvalidInput: failed("Sign-in failed; try again.", 500),
    SdkError: failed("Sign-in failed; try again.", 500),
    StorageError: failed("Try again later.", 503),
    EncryptionUnavailable: failed("This server cannot store tokens (no encryption key).", 500),
    HostedAuthFailed: failed("Sign-in failed; try again.", 500),
  }),
);

/** The consent page Better Auth sends signed authorizations to. */
const consentPage = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const hosted = yield* HostedAuth;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const query = new URL(request.url, config.server.publicUrl).searchParams;
  const clientId = query.get("client_id");
  if (clientId === null) {
    return yield* failure("This authorization request names no client.");
  }
  const headers = new Headers();
  const cookie = request.headers["cookie"];
  if (cookie !== undefined) {
    headers.set("cookie", cookie);
  }
  const details = yield* hosted
    .consentDetails(headers, clientId)
    .pipe(
      Effect.catchTag("HostedAuthFailed", (error) =>
        Effect.logWarning("consent details unavailable", Cause.fail(error)).pipe(
          Effect.as({ client: null, user: null }),
        ),
      ),
    );
  const redirect = query.get("redirect_uri");
  return renderConsent({
    client: details.client?.name ?? clientId,
    clientUri: details.client?.uri,
    clientIcon: details.client?.icon,
    scopes: (query.get("scope") ?? "").split(" ").filter((scope) => scope !== ""),
    user: details.user,
    returnsTo: redirect === null ? undefined : URL.parse(redirect)?.host,
    oauthQuery: query.toString(),
  });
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
    HttpServerError: failed("The consent form is incomplete."),
    HostedAuthFailed: failed("Consent failed; sign in again.", 400),
  }),
);

export const HostedRoutesLive = Layer.mergeAll(
  HttpRouter.add("GET", "/api/auth/*", betterAuthRoute),
  HttpRouter.add("POST", "/api/auth/*", betterAuthRoute),
  HttpRouter.add("OPTIONS", "/api/auth/*", betterAuthRoute),
  HttpRouter.add("GET", "/.well-known/oauth-authorization-server", authorizationServerMetadata),
  HttpRouter.add("GET", "/.well-known/oauth-authorization-server/*", authorizationServerMetadata),
  HttpRouter.add("GET", "/.well-known/openid-configuration", betterAuthRoute),
  HttpRouter.add("GET", "/.well-known/oauth-protected-resource", protectedResourceMetadata),
  HttpRouter.add("GET", "/.well-known/oauth-protected-resource/*", protectedResourceMetadata),
  HttpRouter.add("GET", "/login", login),
  HttpRouter.add("GET", "/oauth/slack/callback", callback),
  HttpRouter.add("GET", "/consent", consentPage),
  HttpRouter.add("POST", "/consent", consentAnswer),
);
