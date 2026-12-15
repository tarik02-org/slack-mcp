/** The MCP tools, as contracts; handlers live in `ToolsLive.ts`. */
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";

import { CurrentPrincipal } from "../auth/principal.ts";

/** A tool call that failed in a way the model can act on; never carries tokens or payloads. */
export class ToolFailure extends Schema.TaggedError<ToolFailure, { readonly brand: unique symbol }>()("ToolFailure", {
  message: Schema.String,
  /** Slack's error code (`channel_not_found`, `missing_scope`, …) or this server's reason. */
  code: Schema.String,
}) {}

export const SendMessage = Tool.make("send_message", {
  description:
    "Send a message to a Slack channel, DM, or thread as the signed-in user. `text` is Slack mrkdwn; `blocks` is Block Kit JSON (then `text` is the notification fallback). Mention people as <@U123>. The server appends an attribution footer.",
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
  dependencies: [CurrentPrincipal],
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

export const SubscribeThread = Tool.make("subscribe_thread", {
  description:
    "Watch a Slack thread for replies, edits, deletions, and reactions. Returns a resource URI: the server sends notifications/resources/updated for it as events arrive, and reading it returns the events since the last read. Needs the X-Slack-App-Token header in passthrough mode.",
  parameters: Schema.Struct({
    channel: Schema.String,
    thread_ts: Schema.String.annotate({ description: "The `ts` of the thread's parent message." }),
    include_own: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Also deliver your own messages and reactions." }),
    ),
  }),
  success: Schema.Struct({ subscription_id: Schema.String, resource_uri: Schema.String, expires_at: Schema.String }),
  failure: ToolFailure,
  dependencies: [CurrentPrincipal],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Idempotent, false);

export const Unsubscribe = Tool.make("unsubscribe", {
  description: "Stop a subscription created by subscribe_thread.",
  parameters: Schema.Struct({ subscription_id: Schema.String }),
  failure: ToolFailure,
  dependencies: [CurrentPrincipal],
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Idempotent, true);

export const SlackTools = Toolkit.make(SendMessage, SubscribeThread, Unsubscribe);
