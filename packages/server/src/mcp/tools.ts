/** The MCP tools, as contracts; handlers live in `ToolsLive.ts`. */
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";

import { CurrentPrincipal } from "../auth/principal.ts";
import { SubscriptionInfo } from "../subscriptions/schema.ts";
import { Delivery, DeliveryAttempt, Webhook } from "../webhook/schema.ts";

/** A tool call that failed in a way the model can act on; never carries tokens or payloads. */
export class ToolFailure extends Schema.TaggedError<ToolFailure, { readonly brand: unique symbol }>()("ToolFailure", {
  message: Schema.String,
  /** Slack's error code (`channel_not_found`, `missing_scope`, …) or this server's reason. */
  code: Schema.String,
}) {}

const dependencies = [CurrentPrincipal];

export const SendMessage = Tool.make("send_message", {
  description:
    "Send a message to a Slack channel, DM, or thread as the signed-in user. `text` is Slack mrkdwn; `blocks` is Block Kit JSON (then `text` is the notification fallback). Mention people as <@U123>; a plain @handle is rewritten when exactly one member has it. The server appends an attribution footer.",
  parameters: Schema.Struct({
    channel: Schema.String.annotate({ description: "Channel, DM, or group id (C…, D…, G…)." }),
    text: Schema.optionalKey(Schema.String),
    blocks: Schema.optionalKey(Schema.Array(Schema.JsonObject)),
    thread_ts: Schema.optionalKey(Schema.String.annotate({ description: "Reply in this thread." })),
    reply_broadcast: Schema.optionalKey(Schema.Boolean),
    unfurl_links: Schema.optionalKey(Schema.Boolean),
    unfurl_media: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({ channel: Schema.String, ts: Schema.String }),
  failure: ToolFailure,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

export const Subscribe = Tool.make("subscribe", {
  description:
    "Watch Slack for events. Targets: `thread` (replies, edits, deletions, reactions to the parent), `channel`, `mentions`, `direct_messages`, `addressed_to_me` (DMs, mentions, threads you take part in, reactions to your messages). Events go to the returned resource URI (notifications/resources/updated, read it for the events) and/or a webhook from webhooks_create. Needs the X-Slack-App-Token header in passthrough mode. Idle subscriptions end after ttl_minutes (default 60, at most 1440); reading the resource extends them.",
  parameters: Schema.Struct({
    target: Schema.Literals(["thread", "channel", "mentions", "direct_messages", "addressed_to_me"]),
    channel: Schema.optionalKey(Schema.String.annotate({ description: "Required for `thread` and `channel`." })),
    thread_ts: Schema.optionalKey(Schema.String.annotate({ description: "The thread parent's `ts`, for `thread`." })),
    include_own: Schema.optionalKey(Schema.Boolean.annotate({ description: "Also deliver your own events." })),
    notify: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Deliver through the MCP resource (default true)." }),
    ),
    webhook_id: Schema.optionalKey(Schema.String.annotate({ description: "Also deliver to this webhook." })),
    ttl_minutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 }))),
  }),
  success: SubscriptionInfo,
  failure: ToolFailure,
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Idempotent, false);

export const ListSubscriptions = Tool.make("list_subscriptions", {
  description: "Your subscriptions, including recently ended ones and why they ended.",
  success: Schema.Struct({ subscriptions: Schema.Array(SubscriptionInfo) }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const Unsubscribe = Tool.make("unsubscribe", {
  description: "End a subscription. Its webhook receives `subscription.ended`.",
  parameters: Schema.Struct({ subscription_id: Schema.String }),
  failure: ToolFailure,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Idempotent, true);

const WebhookId = Schema.Struct({ webhook_id: Schema.String });
const SecretClaim = Schema.Struct({
  secret_claim_url: Schema.String.annotate({
    description: "Open once, within 15 minutes, to see the signing secret. It is never shown anywhere else.",
  }),
  claim_expires_at: Schema.String,
});

export const WebhooksCreate = Tool.make("webhooks_create", {
  description:
    "Register an https endpoint for subscription events. Signs with Standard Webhooks (webhook-id, webhook-timestamp, webhook-signature) by default, or GitHub-style X-Hub-Signature-256. Returns a one-time link to the signing secret; give it to the user, do not open it. Webhooks belong to your Slack identity and outlive this session, but in bring-your-own-token mode the server holds no credentials: events reach a webhook only while some session of yours with an app token is connected. Always-on delivery needs hosted sign-in.",
  parameters: Schema.Struct({
    url: Schema.String,
    format: Schema.optionalKey(Schema.Literals(["standard_webhooks", "github"])),
  }),
  success: Schema.Struct({ webhook: Webhook, ...SecretClaim.fields, delivery: Schema.String }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const WebhooksList = Tool.make("webhooks_list", {
  description: "Your webhooks, with their health.",
  success: Schema.Struct({ webhooks: Schema.Array(Webhook) }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const WebhooksDelete = Tool.make("webhooks_delete", {
  description: "Delete a webhook and its delivery log.",
  parameters: WebhookId,
  failure: ToolFailure,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true);

export const WebhooksTest = Tool.make("webhooks_test", {
  description: "Queue a `webhook.test` delivery; check webhooks_deliveries for the result.",
  parameters: WebhookId,
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const WebhooksDeliveries = Tool.make("webhooks_deliveries", {
  description: "Recent deliveries of a webhook, newest first, with every attempt's outcome.",
  parameters: Schema.Struct({
    webhook_id: Schema.String,
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  success: Schema.Struct({
    deliveries: Schema.Array(Schema.Struct({ delivery: Delivery, attempts: Schema.Array(DeliveryAttempt) })),
  }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const WebhooksRotateSecret = Tool.make("webhooks_rotate_secret", {
  description: "Replace a webhook's signing secret; returns a one-time link to the new one.",
  parameters: WebhookId,
  success: SecretClaim,
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const SlackTools = Toolkit.make(
  SendMessage,
  Subscribe,
  ListSubscriptions,
  Unsubscribe,
  WebhooksCreate,
  WebhooksList,
  WebhooksDelete,
  WebhooksTest,
  WebhooksDeliveries,
  WebhooksRotateSecret,
);
