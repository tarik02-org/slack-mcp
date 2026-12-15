/** Opt-in retry of rate-limited calls, waiting as long as Slack asks. */
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { SlackRateLimited } from "./error.ts";

export interface Options {
  /** Retries after the first attempt. */
  readonly times: number;
  /** The wait when Slack sends no `Retry-After`. */
  readonly fallback?: Duration.Input;
  /** Longer waits are not waited out: the rate limit fails through for the caller to report. */
  readonly maxWait?: Duration.Input;
}

const isSlackRateLimited = Schema.is(SlackRateLimited);

/** `operation.pipe(retryRateLimited({ times: 3 }))`. */
export const retryRateLimited =
  (options: Options) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    const attempt = (left: number): Effect.Effect<A, E, R> =>
      left === 0
        ? effect
        : effect.pipe(
            Effect.catchIf(isSlackRateLimited, (limited) => {
              const wait =
                limited.retryAfterMillis === undefined
                  ? Duration.fromInputUnsafe(options.fallback ?? Duration.seconds(1))
                  : Duration.millis(limited.retryAfterMillis);
              if (
                options.maxWait !== undefined &&
                Duration.isGreaterThan(wait, Duration.fromInputUnsafe(options.maxWait))
              ) {
                return Effect.fail(limited);
              }
              return Effect.logDebug("Slack rate-limited the call; retrying").pipe(
                Effect.annotateLogs({ method: limited.method, waitMs: Duration.toMillis(wait), retriesLeft: left - 1 }),
                Effect.andThen(Effect.sleep(wait)),
                Effect.andThen(attempt(left - 1)),
              );
            }),
          );
    return attempt(options.times);
  };
