import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RateLimiter from "effect/persistence/RateLimiter";

import { ServerConfig } from "../config/ServerConfig.ts";
import { TooManyRequests } from "./error.ts";
import { ownerKey } from "./principal.ts";
import { RequestLimits } from "./RequestLimits.ts";

export const makeRequestLimits = Effect.fn("makeRequestLimits")(function* () {
  const limits = (yield* ServerConfig).limits;
  const limiter = yield* RateLimiter.RateLimiter;

  const consume = (key: string, limit: number) =>
    limiter.consume({ key, limit, window: Duration.seconds(1), algorithm: "token-bucket" }).pipe(
      Effect.asVoid,
      Effect.catchTag("RateLimiterError", (error) =>
        error.reason._tag === "RateLimitExceeded"
          ? Effect.fail(
              new TooManyRequests({
                message: "too many requests",
                retryAfterMillis: Duration.toMillis(error.reason.retryAfter),
              }),
            )
          : // A limiter that cannot answer lets the request through (fail open), and says so.
            Effect.logWarning("rate limiter unavailable; request allowed", Cause.fail(error)),
      ),
    );

  return RequestLimits.of({
    identity: (principal) => consume(`identity:${ownerKey(principal)}`, limits.requestsPerSecond),
    address: (address) => consume(`address:${address}`, limits.addressRequestsPerSecond),
  });
});

export const RequestLimitsLive = Layer.effect(RequestLimits, makeRequestLimits());
