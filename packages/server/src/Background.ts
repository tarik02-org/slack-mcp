import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/**
 * Work that outlives the request that started it, such as routing a Slack event after its
 * acknowledgement. A long-lived process forks it; a request-scoped host keeps the request alive for
 * it (`waitUntil`).
 */
export class Background extends Context.Service<
  Background,
  {
    readonly run: (effect: Effect.Effect<void>) => Effect.Effect<void>;
  }
>()("@slack-mcp/server/Background") {}
