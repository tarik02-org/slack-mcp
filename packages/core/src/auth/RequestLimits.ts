import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type { TooManyRequests } from "./error.ts";
import type { Principal } from "./principal.ts";

/** Token buckets per Slack identity and per client address (`limits` in the configuration). */
export class RequestLimits extends Context.Service<
  RequestLimits,
  {
    readonly identity: (principal: Principal) => Effect.Effect<void, TooManyRequests>;
    readonly address: (address: string) => Effect.Effect<void, TooManyRequests>;
  }
>()("@slack-mcp/server/RequestLimits") {}
