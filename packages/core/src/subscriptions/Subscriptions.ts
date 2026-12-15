import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

import type { Principal } from "../auth/principal.ts";
import type { Filters, Target, ThreadMemory } from "../events/subscription.ts";
import type { StorageError } from "../storage/error.ts";
import type { SubscriptionNotFound, SubscriptionRejected } from "./error.ts";
import type { InboxEvent, Sinks, SubscriptionEvents, SubscriptionInfo } from "./schema.ts";

export interface SubscribeRequest {
  readonly target: Target;
  readonly filters: Filters;
  readonly sinks: Sinks;
  /** Idle lifetime; reads extend it. Required lifetime for passthrough, optional for hosted. */
  readonly ttlMinutes: number | undefined;
  /** Threads to follow from the start (`AddressedToMe` backfill). */
  readonly memory: ThreadMemory;
}

/** A page of a subscription's inbox after a cursor (`events/poll`). */
export interface InboxPoll {
  readonly events: ReadonlyArray<InboxEvent>;
  /** The cursor after these events. */
  readonly cursor: number;
  /** Events between the given cursor and this page aged out. */
  readonly truncated: boolean;
  readonly hasMore: boolean;
}

/** A live view of a subscription's inbox (`events/stream`); it completes when the subscription ends. */
export interface InboxStream {
  readonly cursor: number;
  readonly truncated: boolean;
  readonly events: Stream.Stream<InboxEvent>;
}

/**
 * Subscriptions to Slack events, kept in SQLite. Passthrough ones end when idle and on restart (the
 * server cannot reconnect without the client's token); hosted ones are durable. Delivery: the MCP
 * resource with update notifications, the Events extension (poll and stream), and webhooks. When
 * one ends, its resource reports why and its webhook receives `subscription.ended`.
 */
export class Subscriptions extends Context.Service<
  Subscriptions,
  {
    readonly subscribe: (
      principal: Principal,
      request: SubscribeRequest,
    ) => Effect.Effect<SubscriptionInfo, SubscriptionRejected | StorageError>;
    readonly unsubscribe: (
      principal: Principal,
      id: string,
    ) => Effect.Effect<void, SubscriptionNotFound | StorageError>;
    readonly list: (principal: Principal) => Effect.Effect<ReadonlyArray<SubscriptionInfo>, StorageError>;
    /** Events since the resource's last read; extends an idle subscription's lifetime. */
    readonly read: (
      principal: Principal,
      id: string,
    ) => Effect.Effect<SubscriptionEvents, SubscriptionNotFound | StorageError>;
    /** `after: null` starts at the newest event. */
    readonly poll: (
      principal: Principal,
      id: string,
      after: number | null,
      max: number,
    ) => Effect.Effect<InboxPoll, SubscriptionNotFound | StorageError>;
    readonly stream: (
      principal: Principal,
      id: string,
      after: number | null,
    ) => Effect.Effect<InboxStream, SubscriptionNotFound | StorageError, Scope.Scope>;
    /** URIs of subscription resources that changed (an event, an end), for `notifications/resources/updated`. */
    readonly updated: Stream.Stream<string>;
    /** Routes one verified HTTP Events API delivery of a configured app. */
    readonly ingest: (appId: string, payload: Schema.Json) => Effect.Effect<void>;
    /**
     * Ends the passthrough subscriptions a restart orphaned, then runs the Socket Mode feeds of the
     * configured apps until interrupted. Long-lived runtimes fork it once.
     */
    readonly runFeeds: Effect.Effect<void>;
    /** Ends expired subscriptions and forgets old tombstones and inbox events; run every minute or so. */
    readonly sweep: Effect.Effect<void>;
  }
>()("@slack-mcp/server/Subscriptions") {}
