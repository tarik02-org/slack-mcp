import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type { Principal } from "../auth/principal.ts";
import type { Filters, Target } from "../events/subscription.ts";
import type { SubscriptionNotFound, SubscriptionRejected } from "./error.ts";
import type { SubscriptionEvents, SubscriptionInfo } from "./schema.ts";

/**
 * Live subscriptions to Slack events, delivered as MCP resource updates. Passthrough subscriptions
 * live in memory, end with inactivity, and need the client's app token for Socket Mode.
 */
export class Subscriptions extends Context.Service<
  Subscriptions,
  {
    readonly subscribe: (
      principal: Principal,
      target: Target,
      filters: Filters,
    ) => Effect.Effect<SubscriptionInfo, SubscriptionRejected>;
    readonly unsubscribe: (principal: Principal, id: string) => Effect.Effect<void, SubscriptionNotFound>;
    /** Takes the buffered events and extends the subscription's lifetime. */
    readonly read: (principal: Principal, id: string) => Effect.Effect<SubscriptionEvents, SubscriptionNotFound>;
  }
>()("@slack-mcp/server/Subscriptions") {}
