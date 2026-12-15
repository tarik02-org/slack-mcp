/** Who a request acts for, and the Slack credential that acts for them. */
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import type * as Redacted from "effect/Redacted";

/** The Slack user and app behind a token, from `auth.test`. */
export interface SlackIdentity {
  readonly teamId: string;
  readonly userId: string;
  readonly enterpriseId: string | undefined;
  readonly appId: string | undefined;
  readonly appName: string | undefined;
}

export type Principal = Data.TaggedEnum<{
  /** A client that brought its own tokens; nothing about it is stored. */
  Passthrough: {
    readonly identity: SlackIdentity;
    readonly userToken: Redacted.Redacted;
    /** `xapp-`, for Socket Mode events; without it the client cannot subscribe. */
    readonly appToken: Redacted.Redacted | undefined;
    /** SHA-256 of the user token: the key for limits and ownership, never the token itself. */
    readonly tokenKey: string;
  };
  /** A user signed in through Slack OAuth; the server holds their token. */
  HostedUser: {
    readonly identity: SlackIdentity;
    readonly userId: string;
  };
}>;
export const Principal = Data.taggedEnum<Principal>();

/** The principal of the MCP request being handled; provided by the HTTP auth middleware. */
export class CurrentPrincipal extends Context.Service<CurrentPrincipal, Principal>()(
  "@slack-mcp/server/CurrentPrincipal",
) {}

/**
 * What a principal's subscriptions and webhooks belong to: the Slack identity (team, user, app), so
 * the same person keeps them across new tokens and across passthrough and hosted sign-in.
 */
export const ownerKey = (principal: Principal) =>
  `slack:${principal.identity.teamId}:${principal.identity.userId}:${principal.identity.appId ?? "-"}`;
