import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import type { DeliveredEvent, EndReason, InboxEvent, SubscriptionRecord } from "../subscriptions/schema.ts";
import type { StorageError } from "./error.ts";

export interface InboxPage {
  readonly events: ReadonlyArray<InboxEvent>;
  /** The oldest sequence number still stored (events before it aged out or overflowed). */
  readonly oldestSeq: number;
  /** The last sequence number assigned. */
  readonly latestSeq: number;
}

/** Subscriptions, their inboxes, and the processed-event ledger. */
export class SubscriptionStore extends Context.Service<
  SubscriptionStore,
  {
    readonly insert: (record: SubscriptionRecord, createdAt: number) => Effect.Effect<void, StorageError>;
    readonly get: (id: string) => Effect.Effect<Option.Option<SubscriptionRecord>, StorageError>;
    readonly listByOwner: (owner: string) => Effect.Effect<ReadonlyArray<SubscriptionRecord>, StorageError>;
    readonly activeFor: (
      appId: string,
      teamId: string,
    ) => Effect.Effect<ReadonlyArray<SubscriptionRecord>, StorageError>;
    readonly setMemory: (id: string, memory: ReadonlyArray<string>) => Effect.Effect<void, StorageError>;
    /** Appends to the inbox and prunes it to `capacity`; answers the event's sequence number. */
    readonly append: (
      id: string,
      delivered: DeliveredEvent,
      receivedAt: number,
      capacity: number,
    ) => Effect.Effect<number, StorageError>;
    readonly readSince: (id: string, afterSeq: number, limit: number) => Effect.Effect<InboxPage, StorageError>;
    /** Records what the resource returned, and the new idle deadline (`null` keeps a durable one). */
    readonly markRead: (id: string, seq: number, expiresAt: number | null) => Effect.Effect<void, StorageError>;
    readonly end: (id: string, reason: EndReason, forgetAt: number) => Effect.Effect<void, StorageError>;
    /** Active subscriptions past their deadline, and ended ones past their tombstone. */
    readonly due: (now: number) => Effect.Effect<ReadonlyArray<SubscriptionRecord>, StorageError>;
    readonly remove: (id: string) => Effect.Effect<void, StorageError>;
    /** `true` the first time an event id is seen within the dedupe window. */
    readonly firstDelivery: (eventId: string, now: number) => Effect.Effect<boolean, StorageError>;
    /** Drops inbox events and processed ids older than `before`. */
    readonly prune: (before: number) => Effect.Effect<void, StorageError>;
    readonly countActive: Effect.Effect<number, StorageError>;
    /** Ends every active passthrough subscription (after a restart nothing can feed them). */
    readonly endPassthrough: (
      reason: EndReason,
      forgetAt: number,
    ) => Effect.Effect<ReadonlyArray<SubscriptionRecord>, StorageError>;
  }
>()("@slack-mcp/server/SubscriptionStore") {}
