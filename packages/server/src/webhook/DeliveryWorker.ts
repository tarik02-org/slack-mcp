import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/** Webhook delivery: each `tick` attempts the deliveries that are due. Runtimes decide how often. */
export class DeliveryWorker extends Context.Service<
  DeliveryWorker,
  {
    readonly tick: Effect.Effect<void>;
  }
>()("@slack-mcp/server/DeliveryWorker") {}
