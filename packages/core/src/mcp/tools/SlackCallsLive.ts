import { SlackRateLimited } from "@distilled.cloud/slack/Errors";
import type { SlackOpContext } from "@distilled.cloud/slack/Protocol";
import type * as SlackRetry from "@distilled.cloud/slack/Retry";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";

import type { Principal } from "../../auth/principal.ts";
import { UserTokens } from "../../auth/UserTokens.ts";
import { ServerConfig } from "../../config/ServerConfig.ts";
import { provideSlack } from "../../slack/client.ts";
import { failWithLog, slackFailures, ToolFailure } from "./failure.ts";
import type { SlackCallError } from "./failure.ts";
import { SlackCalls } from "./SlackCalls.ts";

const maxRateLimitWait = Duration.seconds(5);

// A short rate limit is waited out (the call did not run); a long one reaches the model with its wait.
const shortRateLimitRetry: SlackRetry.Options = {
  while: (error) =>
    Predicate.isTagged(error, "SlackRateLimited") &&
    error instanceof SlackRateLimited &&
    (error.retryAfter === undefined || Duration.isLessThanOrEqualTo(error.retryAfter, maxRateLimitWait)),
  backoff: { baseMs: 1_000, factor: 1, capMs: Duration.toMillis(maxRateLimitWait), maxRetries: 2, serverHint: true },
};

export const makeSlackCalls = Effect.fn("makeSlackCalls")(function* () {
  const config = yield* ServerConfig;
  const http = yield* HttpClient.HttpClient;
  const tokens = yield* UserTokens;

  const userToken = Effect.fn("SlackCalls.userToken")(
    function* (principal: Principal) {
      return yield* tokens.forPrincipal(principal);
    },
    Effect.catchTag("UserTokenUnavailable", (error) => {
      const failure = new ToolFailure({ message: error.message, code: "not_signed_in" });
      // With a cause the token exists but storage or decryption failed: a server fault worth a log line.
      return error.cause === undefined ? Effect.fail(failure) : failWithLog(failure)(error);
    }),
  );

  const run = Effect.fn("SlackCalls.run")(function* <A>(
    principal: Principal,
    call: Effect.Effect<A, SlackCallError, SlackOpContext>,
  ) {
    const token = yield* userToken(principal);
    return yield* call.pipe(
      provideSlack({ token, apiUrl: config.server.slackApiUrl, http, retry: shortRateLimitRetry }),
      slackFailures,
    );
  });

  return SlackCalls.of({ run, userToken });
});

export const SlackCallsLive = Layer.effect(SlackCalls, makeSlackCalls());
