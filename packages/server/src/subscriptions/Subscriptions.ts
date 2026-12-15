import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type { Principal } from "../auth/principal.ts";
import type { Filters, Target } from "../events/subscription.ts";
import type { StorageError } from "../storage/error.ts";
import type { SubscriptionNotFound, SubscriptionRejected } from "./error.ts";
import type { Sinks, SubscriptionEvents, SubscriptionInfo } from "./schema.ts";

export interface SubscribeRequest {
  readonly target: Target;
  readonly filters: Filters;
  readonly sinks: Sinks;
  /** Idle lifetime; reads extend it. Capped by the server. */
  readonly ttlMinutes: number | undefined;
}

/**
 * Live subscriptions to Slack events, delivered as MCP resource updates and/or webhooks.
 * Passthrough subscriptions live in memory, end when idle, and need the client's app token.
 * When one ends, its resource reports why and its webhook receives `subscription.ended`.
 */
export class Subscriptions extends Context.Service<
  Subscriptions,
  {
    readonly subscribe: (
      principal: Principal,
      request: SubscribeRequest,
    ) => Effect.Effect<SubscriptionInfo, SubscriptionRejected | StorageError>;
    readonly unsubscribe: (principal: Principal, id: string) => Effect.Effect<void, SubscriptionNotFound>;
    readonly list: (principal: Principal) => Effect.Effect<ReadonlyArray<SubscriptionInfo>>;
    /** Takes the buffered events and extends an active subscription's lifetime. */
    readonly read: (principal: Principal, id: string) => Effect.Effect<SubscriptionEvents, SubscriptionNotFound>;
  }
>()("@slack-mcp/server/Subscriptions") {}
