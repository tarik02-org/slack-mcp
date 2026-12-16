import { metadataResponse } from "@better-auth/oauth-provider";
import * as Effect from "effect/Effect";
import * as Cookies from "effect/http/Cookies";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../config/ServerConfig.ts";
import { AuthDatabase } from "./AuthDatabase.ts";
import { makeBetterAuth } from "./better-auth.ts";
import { HostedAuth, HostedAuthFailed } from "./HostedAuth.ts";
import type { SlackAccount } from "./HostedAuth.ts";

const Redirect = Schema.Struct({ url: Schema.String });
const decodeRedirect = Schema.decodeUnknownOption(Redirect);

const ProtectedResourceMetadata = Schema.StructWithRest(
  Schema.Struct({ scopes_supported: Schema.optionalKey(Schema.Array(Schema.String)) }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
const decodeProtectedResourceMetadata = Schema.decodeUnknownOption(ProtectedResourceMetadata);

/**
 * Better Auth's error reduced to its name, message and stack: an `APIError` also carries response
 * headers, which can hold the session's `Set-Cookie`.
 */
const sanitized = (error: unknown) => {
  if (!(error instanceof Error)) {
    return new Error("Better Auth threw a non-error value");
  }
  const safe = new Error(`${error.name}: ${error.message}`);
  if (error.stack !== undefined) {
    safe.stack = error.stack;
  }
  return safe;
};

/** Runs a Better Auth promise; its failures reach callers as one tag, with the sanitized error as cause. */
const call = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      new HostedAuthFailed({ message: `sign-in failed: ${operation}`, operation, cause: sanitized(error) }),
  });

const disabled = new HostedAuthFailed({ message: "hosted sign-in is not configured", operation: "disabled" });

export const HostedAuthLive = Layer.effect(
  HostedAuth,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const { authSecret, encryptionKey, publicUrl } = config.server;
    if (config.apps.length === 0 || authSecret === undefined || encryptionKey === undefined) {
      return HostedAuth.of({
        enabled: false,
        handler: () => Effect.fail(disabled),
        authorizationServerMetadata: () => Effect.fail(disabled),
        protectedResourceMetadata: () => Effect.fail(disabled),
        verify: () => Effect.fail(disabled),
        signIn: () => Effect.fail(disabled),
        consentDetails: () => Effect.fail(disabled),
        consent: () => Effect.fail(disabled),
      });
    }

    const backend = yield* AuthDatabase;
    const auth = makeBetterAuth({ ...backend, publicUrl, secret: Redacted.value(authSecret) });
    yield* call("migrate", () => auth.migrate()).pipe(Effect.orDie);
    const absolute = (url: string) => new URL(url, publicUrl).href;

    const signIn = Effect.fn("HostedAuth.signIn")(function* (account: SlackAccount, oauthQuery: string | null) {
      const result = yield* call("signIn", () =>
        auth.instance.api.slackSignIn({
          body: {
            providerId: `slack:${account.appId}`,
            accountId: `${account.teamId}:${account.slackUserId}`,
            email: account.email,
            emailVerified: account.emailVerified,
            name: account.name,
            ...(account.image === undefined ? {} : { image: account.image }),
            ...(oauthQuery === null ? {} : { oauth_query: oauthQuery }),
          },
          headers: new Headers({ accept: "application/json" }),
          returnHeaders: true,
        }),
      );
      const answer: unknown = result.response;
      const redirect = decodeRedirect(answer);
      const setCookies = result.headers.getSetCookie();
      // A resumed authorization answers its redirect instead of the user; the new session names the user.
      const cookie = Cookies.toCookieHeader(Cookies.fromSetCookie(setCookies));
      const session = yield* call("session", () => auth.instance.api.getSession({ headers: new Headers({ cookie }) }));
      if (session === null) {
        return yield* new HostedAuthFailed({ message: "sign-in started no session", operation: "signIn" });
      }
      return {
        userId: session.user.id,
        setCookies,
        redirectTo: redirect._tag === "Some" ? absolute(redirect.value.url) : null,
      };
    });

    const consent = Effect.fn("HostedAuth.consent")(function* (headers: Headers, accept: boolean, oauthQuery: string) {
      const answer: unknown = yield* call("consent", () =>
        auth.instance.api.oauth2Consent({ body: { accept, oauth_query: oauthQuery }, headers }),
      );
      const redirect = decodeRedirect(answer);
      if (redirect._tag === "None") {
        return yield* new HostedAuthFailed({ message: "consent did not answer a redirect", operation: "consent" });
      }
      return absolute(redirect.value.url);
    });

    const consentDetails = Effect.fn("HostedAuth.consentDetails")(function* (headers: Headers, clientId: string) {
      const session = yield* call("session", () => auth.instance.api.getSession({ headers }));
      // An unknown or disabled client is no detail: the authorization itself refuses it.
      const client = yield* call("client", () =>
        auth.instance.api.getOAuthClientPublic({ query: { client_id: clientId }, headers }),
      ).pipe(Effect.option);
      return {
        client:
          client._tag === "None"
            ? null
            : { name: client.value.client_name, uri: client.value.client_uri, icon: client.value.logo_uri },
        user: session === null ? null : { name: session.user.name, image: session.user.image ?? undefined },
      };
    });

    const verify = Effect.fn("HostedAuth.verify")(function* (request: Request) {
      const outcome = yield* call("verify", () => auth.verify(request));
      return "userId" in outcome
        ? { _tag: "User" as const, userId: outcome.userId }
        : { _tag: "Rejected" as const, response: outcome.rejection };
    });

    const authorizationServerMetadata = Effect.fn("HostedAuth.authorizationServerMetadata")(function* (
      request: Request,
    ) {
      const metadata = yield* call("metadata", () =>
        auth.instance.api.getOAuthServerConfig({ request, asResponse: false }),
      );
      return metadataResponse({ ...metadata, authorization_response_iss_parameter_supported: false });
    });

    // `@better-auth/mcp` strips `offline_access` from RFC 9728 metadata, so discovering MCP clients omit it and get no refresh token.
    const protectedResourceMetadata = Effect.fn("HostedAuth.protectedResourceMetadata")(function* (request: Request) {
      const response = yield* call("protectedResourceMetadata", () => auth.instance.handler(request));
      if (response.status !== 200) {
        return response;
      }
      const body: unknown = yield* call("protectedResourceMetadata", () => response.json());
      const metadata = decodeProtectedResourceMetadata(body);
      if (metadata._tag === "None") {
        return metadataResponse(body);
      }
      const scopes = metadata.value.scopes_supported ?? [];
      const scopes_supported = scopes.includes("offline_access") ? scopes : [...scopes, "offline_access"];
      return metadataResponse({ ...metadata.value, scopes_supported });
    });

    return HostedAuth.of({
      enabled: true,
      handler: (request) => call("handler", () => auth.instance.handler(request)),
      authorizationServerMetadata,
      protectedResourceMetadata,
      verify,
      signIn,
      consentDetails,
      consent,
    });
  }),
);
