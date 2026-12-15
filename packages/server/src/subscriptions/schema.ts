import * as Schema from "effect/Schema";

import { SlackEvent } from "../events/event.ts";
import { Target } from "../events/subscription.ts";

export const SubscriptionInfo = Schema.Struct({
  id: Schema.String,
  /** Read it for buffered events; `notifications/resources/updated` names it when events arrive. */
  uri: Schema.String,
  target: Target,
  /** ISO time after which an idle subscription is dropped; reading it extends it. */
  expiresAt: Schema.String,
});
export type SubscriptionInfo = typeof SubscriptionInfo.Type;

export const DeliveredEvent = Schema.Struct({
  eventId: Schema.String,
  eventTime: Schema.Finite,
  teamId: Schema.String,
  event: SlackEvent,
});
export type DeliveredEvent = typeof DeliveredEvent.Type;

export const SubscriptionEvents = Schema.Struct({
  subscription: SubscriptionInfo,
  /** Events since the previous read, oldest first. */
  events: Schema.Array(DeliveredEvent),
  /** Events dropped because the buffer was full before this read. */
  dropped: Schema.Finite,
});
export type SubscriptionEvents = typeof SubscriptionEvents.Type;
export const encodeSubscriptionEventsJson = Schema.encodeEffect(Schema.fromJsonString(SubscriptionEvents));

export const subscriptionUri = (id: string) => `slack://subscriptions/${id}`;
