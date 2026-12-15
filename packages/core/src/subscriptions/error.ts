import * as Schema from "effect/Schema";

/** The subscription cannot be created; the reason tells the client what to change. */
export class SubscriptionRejected extends Schema.TaggedError<SubscriptionRejected, { readonly brand: unique symbol }>()(
  "SubscriptionRejected",
  {
    message: Schema.String,
    reason: Schema.Literals([
      "NoAppToken",
      "TooManySubscriptions",
      "HostedUnavailable",
      "WebhookNotFound",
      "NoSink",
      "InvalidTarget",
      "NoEventFeed",
      "WebhooksDisabled",
    ]),
  },
) {}

/** No subscription with this id belongs to the caller (it may have expired). */
export class SubscriptionNotFound extends Schema.TaggedError<SubscriptionNotFound, { readonly brand: unique symbol }>()(
  "SubscriptionNotFound",
  { message: Schema.String, id: Schema.String },
) {}
