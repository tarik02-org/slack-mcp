import * as Schema from "effect/Schema";

import { DeliveryStatus } from "./delivery.ts";

export const WebhookFormat = Schema.Literals(["StandardWebhooks", "GitHub"]);
export type WebhookFormat = typeof WebhookFormat.Type;

/** A webhook as callers see it; its secret never leaves the store unsealed except through a claim. */
export const Webhook = Schema.Struct({
  id: Schema.String,
  owner: Schema.String,
  url: Schema.String,
  format: WebhookFormat,
  active: Schema.Boolean,
  consecutiveFailures: Schema.Int,
  createdAt: Schema.Finite,
});
export type Webhook = typeof Webhook.Type;

export const AttemptOutcome = Schema.Literals(["Delivered", "Rejected", "Unreachable", "Blocked"]);

export const DeliveryAttempt = Schema.Struct({
  attempt: Schema.Int,
  at: Schema.Finite,
  outcome: AttemptOutcome,
  status: Schema.NullOr(Schema.Int),
  durationMillis: Schema.Int,
});
export type DeliveryAttempt = typeof DeliveryAttempt.Type;

export const Delivery = Schema.Struct({
  id: Schema.String,
  webhookId: Schema.String,
  eventId: Schema.String,
  eventType: Schema.String,
  status: DeliveryStatus,
  attempts: Schema.Int,
  nextAttemptAt: Schema.NullOr(Schema.Finite),
  createdAt: Schema.Finite,
});
export type Delivery = typeof Delivery.Type;

/** The body every webhook receives (Standard Webhooks' recommended envelope). */
export const WebhookBody = Schema.Struct({
  type: Schema.String,
  timestamp: Schema.String,
  data: Schema.Json,
});
export type WebhookBody = typeof WebhookBody.Type;
export const encodeWebhookBodyJson = Schema.encodeEffect(Schema.fromJsonString(WebhookBody));
