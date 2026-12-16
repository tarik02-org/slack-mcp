import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import type { StorageError } from "./error.ts";

/** A hosted user's Slack installation of one app; tokens are `SecretBox`-sealed. */
export interface Installation {
  readonly appId: string;
  readonly teamId: string;
  readonly slackUserId: string;
  /** The Better Auth user. */
  readonly userId: string;
  readonly enterpriseId: string | null;
  readonly scopes: string;
  readonly sealedToken: string;
  readonly sealedRefreshToken: string | null;
  readonly expiresAt: number | null;
  readonly updatedAt: number;
}

export interface OAuthState {
  readonly appId: string;
  /** The signed OAuth authorization query to resume after sign-in, if sign-in began there. */
  readonly continuation: string | null;
}

/** Hosted users' Slack installations and pending Slack OAuth states. */
export class InstallationStore extends Context.Service<
  InstallationStore,
  {
    readonly upsert: (installation: Installation) => Effect.Effect<void, StorageError>;
    /** The user's most recently updated installation. */
    readonly latestForUser: (userId: string) => Effect.Effect<Option.Option<Installation>, StorageError>;
    readonly putState: (stateHash: string, state: OAuthState, expiresAt: number) => Effect.Effect<void, StorageError>;
    /** Removes the state and answers it, if it existed and had not expired. */
    readonly takeState: (stateHash: string, now: number) => Effect.Effect<Option.Option<OAuthState>, StorageError>;
  }
>()("@slack-mcp/server/InstallationStore") {}
