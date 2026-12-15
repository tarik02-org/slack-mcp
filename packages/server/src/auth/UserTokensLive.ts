import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { SecretBox } from "../crypto/SecretBox.ts";
import { InstallationStore } from "../storage/InstallationStore.ts";
import type { Principal } from "./principal.ts";
import { UserTokens, UserTokenUnavailable } from "./UserTokens.ts";

/** Where an installation's token is sealed, so a sealed value copied to another row does not open. */
export const installationTokenContext = (appId: string, teamId: string, slackUserId: string) =>
  `installation:token:${appId}:${teamId}:${slackUserId}`;

export const makeUserTokens = Effect.fn("makeUserTokens")(function* () {
  const store = yield* InstallationStore;
  const box = yield* SecretBox;
  const unavailable = new UserTokenUnavailable({ message: "sign in with Slack again: no usable token is stored" });

  const forPrincipal = Effect.fn("UserTokens.forPrincipal")(function* (principal: Principal) {
    if (principal._tag === "Passthrough") {
      return principal.userToken;
    }
    // TODO(hosted): refresh rotating (`xoxe.`) tokens with `oauth.v2.access` before `expiresAt`.
    const installation = yield* store
      .latestForUser(principal.userId)
      .pipe(
        Effect.catchTag("StorageError", (cause) =>
          Effect.fail(new UserTokenUnavailable({ message: unavailable.message, cause })),
        ),
      );
    if (Option.isNone(installation)) {
      return yield* unavailable;
    }
    const { appId, teamId, slackUserId, sealedToken } = installation.value;
    return yield* box.open(sealedToken, installationTokenContext(appId, teamId, slackUserId)).pipe(
      Effect.catchTags({
        SecretUnreadable: (cause) => Effect.fail(new UserTokenUnavailable({ message: unavailable.message, cause })),
        EncryptionUnavailable: (cause) =>
          Effect.fail(new UserTokenUnavailable({ message: unavailable.message, cause })),
      }),
    );
  });

  return UserTokens.of({ forPrincipal });
});

export const UserTokensLive = Layer.effect(UserTokens, makeUserTokens());
