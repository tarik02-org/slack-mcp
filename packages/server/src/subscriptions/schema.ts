import * as Schema from "effect/Schema";

import { SlackEvent } from "../events/event.ts";
import { Filters, Target } from "../events/subscription.ts";

export const Sinks = Schema.Struct({
  /** Buffer events for the subscription's resource, events/poll and events/stream, and notify. */
  mcp: Schema.Boolean,
  /** Also deliver each event to this webhook. */
  webhookId: Schema.NullOr(Schema.String),
});
export type Sinks = typeof Sinks.Type;

/** `Restarted`: a passthrough subscription's feed needs the client's token, which a restart loses. */
export const EndReason = Schema.Literals(["Expired", "Unsubscribed", "FeedFailed", "Restarted"]);
export type EndReason = typeof EndReason.Type;

/** Passthrough subscriptions end when idle; hosted ones are durable. */
export const SubscriptionMode = Schema.Literals(["Passthrough", "Hosted"]);
export type SubscriptionMode = typeof SubscriptionMode.Type;

export const SubscriptionInfo = Schema.Struct({
  id: Schema.String,
  /** Read it for buffered events; `notifications/resources/updated` names it when events arrive or it ends. */
  uri: Schema.String,
  mode: SubscriptionMode,
  target: Target,
  sinks: Sinks,
  status: Schema.Literals(["Active", "Ended"]),
  endedReason: Schema.NullOr(EndReason),
  /** ISO time after which it ends (idle passthrough) or is forgotten (ended); `null` while durable. */
  expiresAt: Schema.NullOr(Schema.String),
});
export type SubscriptionInfo = typeof SubscriptionInfo.Type;

export const DeliveredEvent = Schema.Struct({
  eventId: Schema.String,
  eventTime: Schema.Finite,
  teamId: Schema.String,
  event: SlackEvent,
});
export type DeliveredEvent = typeof DeliveredEvent.Type;
export const encodeDeliveredEvent = Schema.encodeEffect(DeliveredEvent);
export const DeliveredEventJson = Schema.fromJsonString(DeliveredEvent);

/** One stored event of a subscription, numbered in arrival order (the cursor of reads and polls). */
export interface InboxEvent {
  readonly seq: number;
  readonly delivered: DeliveredEvent;
}

/** A subscription as stored. */
export const SubscriptionRecord = Schema.Struct({
  info: SubscriptionInfo,
  owner: Schema.String,
  appId: Schema.String,
  teamId: Schema.String,
  userId: Schema.String,
  filters: Filters,
  /** Idle lifetime of a passthrough subscription; `null` when durable. */
  lifetimeMillis: Schema.NullOr(Schema.Finite),
  expiresAt: Schema.NullOr(Schema.Finite),
  memory: Schema.Array(Schema.String),
  /** The last sequence number the subscription's resource returned. */
  readCursor: Schema.Finite,
});
export type SubscriptionRecord = typeof SubscriptionRecord.Type;

export const SubscriptionEvents = Schema.Struct({
  subscription: SubscriptionInfo,
  /** Events since the previous read, oldest first. */
  events: Schema.Array(DeliveredEvent),
  /** Events that aged out or overflowed before this read. */
  dropped: Schema.Finite,
});
export type SubscriptionEvents = typeof SubscriptionEvents.Type;
export const encodeSubscriptionEventsJson = Schema.encodeEffect(Schema.fromJsonString(SubscriptionEvents));

export const subscriptionUri = (id: string) => `slack://subscriptions/${id}`;
