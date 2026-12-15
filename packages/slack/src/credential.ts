import * as Data from "effect/Data";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as Redacted from "effect/Redacted";

/** A Slack token, by what it acts as. Tokens authenticate as bearer tokens; client credentials as HTTP Basic. */
export type Credential = Data.TaggedEnum<{
  /** `xoxp-`: acts as the user who installed the app. */
  UserToken: { readonly token: Redacted.Redacted };
  /** `xoxb-`: acts as the app's bot user. */
  BotToken: { readonly token: Redacted.Redacted };
  /** `xapp-`: app-level token, used only to open Socket Mode connections. */
  AppToken: { readonly token: Redacted.Redacted };
  /** An app's client id and secret, for `oauth.v2.access` (HTTP Basic). */
  ClientSecret: { readonly clientId: string; readonly clientSecret: Redacted.Redacted };
}>;
export const Credential = Data.taggedEnum<Credential>();

/** The request transform that authenticates as `credential`. */
export const authorize = Credential.$match({
  UserToken: ({ token }) => HttpClientRequest.bearerToken(token),
  BotToken: ({ token }) => HttpClientRequest.bearerToken(token),
  AppToken: ({ token }) => HttpClientRequest.bearerToken(token),
  ClientSecret: ({ clientId, clientSecret }) => HttpClientRequest.basicAuth(clientId, clientSecret),
});
