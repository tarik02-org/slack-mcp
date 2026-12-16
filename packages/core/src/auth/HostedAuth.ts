import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Better Auth failed outside a client error it answers itself. Carries the operation only. */
export class HostedAuthFailed extends Schema.TaggedError<HostedAuthFailed, { readonly brand: unique symbol }>()(
  "HostedAuthFailed",
  { message: Schema.String, operation: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

export type Verification =
  | { readonly _tag: "User"; readonly userId: string }
  /** Better Auth's own answer (401 with the RFC 9728 challenge, or 403 for a missing scope). */
  | { readonly _tag: "Rejected"; readonly response: Response };

export interface SlackAccount {
  readonly appId: string;
  readonly teamId: string;
  readonly slackUserId: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly name: string;
  readonly image: string | undefined;
}

export interface SignedIn {
  readonly userId: string;
  /** `Set-Cookie` values of the new session, for the browser. */
  readonly setCookies: ReadonlyArray<string>;
  /** Where the browser goes next: the resumed MCP authorization, or `null` for a plain sign-in. */
  readonly redirectTo: string | null;
}

/** What the consent page shows: the client asking (as it registered itself) and the signed-in user. */
export interface ConsentDetails {
  readonly client: {
    readonly name: string | undefined;
    readonly uri: string | undefined;
    readonly icon: string | undefined;
  } | null;
  readonly user: { readonly name: string; readonly image: string | undefined } | null;
}

/**
 * Hosted sign-in and MCP authorization (Better Auth with the OAuth provider, MCP and CIMD
 * plugins). `enabled` is false without configured apps, `server.authSecret` and
 * `server.encryptionKey`; every operation then fails.
 */
export class HostedAuth extends Context.Service<
  HostedAuth,
  {
    readonly enabled: boolean;
    /** Better Auth's routes under `/api/auth`, and its well-known metadata. */
    readonly handler: (request: Request) => Effect.Effect<Response, HostedAuthFailed>;
    readonly authorizationServerMetadata: (request: Request) => Effect.Effect<Response, HostedAuthFailed>;
    readonly protectedResourceMetadata: (request: Request) => Effect.Effect<Response, HostedAuthFailed>;
    readonly verify: (request: Request) => Effect.Effect<Verification, HostedAuthFailed>;
    readonly signIn: (account: SlackAccount, oauthQuery: string | null) => Effect.Effect<SignedIn, HostedAuthFailed>;
    readonly consentDetails: (headers: Headers, clientId: string) => Effect.Effect<ConsentDetails, HostedAuthFailed>;
    /** Records the signed-in user's answer on the consent page; answers where to redirect. */
    readonly consent: (
      headers: Headers,
      accept: boolean,
      oauthQuery: string,
    ) => Effect.Effect<string, HostedAuthFailed>;
  }
>()("@slack-mcp/server/HostedAuth") {}
