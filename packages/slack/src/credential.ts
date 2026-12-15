import * as Data from "effect/Data";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as Redacted from "effect/Redacted";

/** A Slack token, by what it acts as. All three authenticate as a bearer token. */
export type Credential = Data.TaggedEnum<{
  /** `xoxp-`: acts as the user who installed the app. */
  UserToken: { readonly token: Redacted.Redacted };
  /** `xoxb-`: acts as the app's bot user. */
  BotToken: { readonly token: Redacted.Redacted };
  /** `xapp-`: app-level token, used only to open Socket Mode connections. */
  AppToken: { readonly token: Redacted.Redacted };
}>;
export const Credential = Data.taggedEnum<Credential>();

/** The request transform that authenticates as `credential`. */
export const authorize = Credential.$match({
  UserToken: ({ token }) => HttpClientRequest.bearerToken(token),
  BotToken: ({ token }) => HttpClientRequest.bearerToken(token),
  AppToken: ({ token }) => HttpClientRequest.bearerToken(token),
});
