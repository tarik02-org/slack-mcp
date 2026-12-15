/**
 * Resolves the principal of every MCP request before the MCP server sees it. Failures are HTTP
 * answers (401 with `WWW-Authenticate`, 403, 429, 502), not JSON-RPC errors, so MCP clients can
 * start OAuth discovery on a 401.
 */
import * as McpServer from "effect/ai/McpServer";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { admitted } from "../auth/access.ts";
import { PassthroughAuth } from "../auth/PassthroughAuth.ts";
import { RequestLimits } from "../auth/RequestLimits.ts";
import { HostedAuth } from "../auth/HostedAuth.ts";
import { CurrentPrincipal, ownerKey, Principal } from "../auth/principal.ts";
import { authFailures } from "../observability/metrics.ts";
import { InstallationStore } from "../storage/InstallationStore.ts";
import { ServerConfig } from "../config/ServerConfig.ts";

/** User tokens, including rotating ones (`xoxe.xoxp-`). */
const userToken = /^Bearer\s+((?:xoxe\.)?xoxp-\S+)$/;

const refuse = (status: number, error: string, message: string, headers: Record<string, string> = {}) =>
  Effect.all([
    Metric.update(Metric.withAttributes(authFailures, { reason: error }), 1),
    Effect.logDebug("request refused before MCP").pipe(Effect.annotateLogs({ status, error })),
  ]).pipe(Effect.as(HttpServerResponse.jsonUnsafe({ error, message }, { status, headers })));

export const PrincipalMiddleware = HttpRouter.middleware<{ provides: CurrentPrincipal }>()(
  Effect.gen(function* () {
    const passthrough = yield* PassthroughAuth;
    const limits = yield* RequestLimits;
    const hosted = yield* HostedAuth;
    const installations = yield* InstallationStore;
    const config = yield* ServerConfig;
    const challenge = `Bearer realm="slack-mcp", resource_metadata="${new URL("/.well-known/oauth-protected-resource", config.server.publicUrl).href}"`;

    return Effect.fn("PrincipalMiddleware")(
      function* (httpEffect) {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const authorization = request.headers["authorization"];
        const passthroughToken = authorization === undefined ? undefined : userToken.exec(authorization)?.[1];
        let principal: Principal;
        if (passthroughToken !== undefined) {
          const appToken = request.headers["x-slack-app-token"];
          principal = yield* passthrough.authenticate({
            userToken: Redacted.make(passthroughToken),
            appToken: appToken === undefined ? undefined : Redacted.make(appToken),
          });
        } else if (hosted.enabled) {
          // Only headers matter to token verification (DPoP binds method and URL); the body stays unread.
          const headers = new Headers(Object.entries(request.headers));
          const verified = yield* hosted.verify(
            new Request(new URL(request.url, config.server.publicUrl), { method: request.method, headers }),
          );
          if (verified._tag === "Rejected") {
            return HttpServerResponse.fromWeb(verified.response);
          }
          const installation = yield* installations.latestForUser(verified.userId);
          if (Option.isNone(installation)) {
            return yield* refuse(401, "invalid_token", "sign in with Slack again", { "www-authenticate": challenge });
          }
          const { appId, teamId, slackUserId, enterpriseId } = installation.value;
          principal = Principal.HostedUser({
            userId: verified.userId,
            identity: {
              teamId,
              userId: slackUserId,
              enterpriseId: enterpriseId ?? undefined,
              appId,
              appName: config.apps.find((app) => app.id === appId)?.name,
            },
          });
        } else {
          return yield* refuse(401, "unauthorized", "send a Slack user token (xoxp-)", {
            "www-authenticate": challenge,
          });
        }
        yield* Effect.logTrace("request principal resolved").pipe(
          Effect.annotateLogs({
            mode: principal._tag,
            team: principal.identity.teamId,
            user: principal.identity.userId,
            app: principal.identity.appId ?? "-",
          }),
        );
        if (!admitted(config.access, principal.identity)) {
          yield* Effect.logDebug("request refused by access").pipe(
            Effect.annotateLogs({ team: principal.identity.teamId, user: principal.identity.userId }),
          );
          return yield* refuse(403, "access_denied", "this server is not open to your Slack account");
        }
        yield* limits.identity(principal);
        // The MCP session belongs to the Slack identity that opened it; another credential cannot use it.
        return yield* httpEffect.pipe(
          Effect.provideService(CurrentPrincipal, principal),
          Effect.provideService(McpServer.HttpSessionOwner, ownerKey(principal)),
        );
      },
      Effect.catchTags({
        PassthroughDisabled: (error) => refuse(403, "passthrough_disabled", error.message),
        InvalidSlackToken: (error) =>
          refuse(401, "invalid_token", error.message, { "www-authenticate": `${challenge}, error="invalid_token"` }),
        AppNotAllowed: (error) => refuse(403, "app_not_allowed", error.message),
        TooManyRequests: (error) =>
          refuse(429, "too_many_requests", error.message, {
            "retry-after": `${Math.max(1, Math.ceil(error.retryAfterMillis / 1000))}`,
          }),
        SlackUnavailable: (error) =>
          Effect.logWarning("could not verify a token with Slack", Cause.fail(error)).pipe(
            Effect.andThen(refuse(502, "slack_unavailable", error.message)),
          ),
        HostedAuthFailed: (error) =>
          Effect.logError("token verification failed", Cause.fail(error)).pipe(
            Effect.andThen(refuse(500, "sign_in_failed", "token verification failed")),
          ),
        StorageError: (error) =>
          Effect.logError("could not resolve the request's principal", Cause.fail(error)).pipe(
            Effect.andThen(refuse(503, "unavailable", "try again later")),
          ),
      }),
    );
  }),
);
