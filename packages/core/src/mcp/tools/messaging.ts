/** Sending, scheduling, editing, and deleting messages; reactions. Every send and edit carries the footer. */
import * as Chat from "@distilled.cloud/slack/chat";
import * as Reactions from "@distilled.cloud/slack/reactions";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { CurrentPrincipal } from "../../auth/principal.ts";
import { ServerConfig } from "../../config/ServerConfig.ts";
import { MemberDirectory } from "../../mentions/MemberDirectory.ts";
import { ClientPreferences } from "../ClientPreferences.ts";
import { Blocks, compose } from "./common.ts";
import { invalid, ToolFailure } from "./failure.ts";
import { SlackCalls } from "./SlackCalls.ts";

const dependencies = [CurrentPrincipal, ClientPreferences];
const MessageRef = Schema.Struct({ channel: Schema.String, ts: Schema.String });
const content = {
  text: Schema.optionalKey(
    Schema.String.annotate({ description: "Slack mrkdwn; with blocks, the notification fallback." }),
  ),
  blocks: Schema.optionalKey(Blocks.annotate({ description: "Block Kit blocks." })),
};

export const SendMessage = Tool.make("send_message", {
  description:
    "Send a message to a Slack channel, DM, or thread as the signed-in user. `text` is Slack mrkdwn; `blocks` is Block Kit JSON (then `text` is the notification fallback). Mention people as <@U123>; a plain @handle is rewritten when exactly one member has it. The server appends an attribution footer.",
  parameters: Schema.Struct({
    channel: Schema.String.annotate({ description: "Channel, DM, or group id (C…, D…, G…)." }),
    ...content,
    thread_ts: Schema.optionalKey(Schema.String.annotate({ description: "Reply in this thread." })),
    reply_broadcast: Schema.optionalKey(Schema.Boolean),
    unfurl_links: Schema.optionalKey(Schema.Boolean),
    unfurl_media: Schema.optionalKey(Schema.Boolean),
  }),
  success: MessageRef,
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const ScheduleMessage = Tool.make("schedule_message", {
  description: "Schedule a message (same content rules as send_message) for a time up to 120 days ahead.",
  parameters: Schema.Struct({
    channel: Schema.String,
    post_at: Schema.String.annotate({ description: "ISO 8601 time, or Unix seconds." }),
    ...content,
    thread_ts: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({ channel: Schema.String, scheduled_message_id: Schema.String, post_at: Schema.Finite }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const EditMessage = Tool.make("edit_message", {
  description: "Replace the text and/or blocks of one of your messages. The attribution footer stays.",
  parameters: Schema.Struct({ channel: Schema.String, ts: Schema.String, ...content }),
  success: MessageRef,
  failure: ToolFailure,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Idempotent, true);

export const DeleteMessage = Tool.make("delete_message", {
  description: "Delete one of your messages.",
  parameters: MessageRef,
  failure: ToolFailure,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true);

const ReactionParams = Schema.Struct({
  channel: Schema.String,
  ts: Schema.String.annotate({ description: "The message's ts." }),
  name: Schema.String.annotate({ description: "Emoji name without colons, e.g. `eyes`." }),
});

export const AddReaction = Tool.make("add_reaction", {
  description: "React to a message with an emoji.",
  parameters: ReactionParams,
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const RemoveReaction = Tool.make("remove_reaction", {
  description: "Remove your emoji reaction from a message.",
  parameters: ReactionParams,
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const MessagingTools = Toolkit.make(
  SendMessage,
  ScheduleMessage,
  EditMessage,
  DeleteMessage,
  AddReaction,
  RemoveReaction,
);

/** Unix seconds of an ISO time or a seconds string. */
const postAt = (value: string) => {
  if (/^\d+$/.test(value)) {
    return Effect.succeed(Number(value));
  }
  const millis = Date.parse(value);
  return Number.isNaN(millis)
    ? invalid("post_at must be an ISO time or Unix seconds")
    : Effect.succeed(Math.floor(millis / 1000));
};

export const MessagingToolsLive = MessagingTools.toLayer(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const slack = yield* SlackCalls;
    const members = yield* MemberDirectory;

    const prepare = Effect.fnUntraced(function* (message: {
      readonly text?: string;
      readonly blocks?: ReadonlyArray<Schema.JsonObject>;
    }) {
      const principal = yield* CurrentPrincipal;
      const directory = Effect.flatMap(slack.userToken(principal), members.forToken).pipe(
        // Without the directory, @handles stay text; the message still goes out.
        Effect.catchTag("ToolFailure", (error) =>
          Effect.logWarning("member directory unavailable; @handles left as text").pipe(
            Effect.annotateLogs({ code: error.code }),
            Effect.as({ handles: new Map(), members: [] }),
          ),
        ),
      );
      const composed = yield* compose(config, principal, directory, yield* ClientPreferences, {
        text: message.text,
        blocks: message.blocks,
      });
      return { principal, composed };
    });

    return MessagingTools.of({
      send_message: Effect.fn("Tools.send_message")(function* (params) {
        const { principal, composed } = yield* prepare(params);
        const sent = yield* slack.run(
          principal,
          Chat.postMessage({
            channel: params.channel,
            blocks: [...composed.blocks],
            ...(composed.text === undefined ? {} : { text: composed.text }),
            ...(params.thread_ts === undefined ? {} : { thread_ts: params.thread_ts }),
            ...(params.reply_broadcast === undefined ? {} : { reply_broadcast: params.reply_broadcast }),
            ...(params.unfurl_links === undefined ? {} : { unfurl_links: params.unfurl_links }),
            ...(params.unfurl_media === undefined ? {} : { unfurl_media: params.unfurl_media }),
          }),
        );
        return { channel: sent.channel, ts: sent.ts };
      }),

      schedule_message: Effect.fn("Tools.schedule_message")(function* (params) {
        const at = yield* postAt(params.post_at);
        const { principal, composed } = yield* prepare(params);
        const scheduled = yield* slack.run(
          principal,
          Chat.scheduleMessage({
            channel: params.channel,
            post_at: at,
            blocks: [...composed.blocks],
            ...(composed.text === undefined ? {} : { text: composed.text }),
            ...(params.thread_ts === undefined ? {} : { thread_ts: params.thread_ts }),
          }),
        );
        return {
          channel: scheduled.channel,
          scheduled_message_id: scheduled.scheduled_message_id,
          post_at: scheduled.post_at,
        };
      }),

      edit_message: Effect.fn("Tools.edit_message")(function* (params) {
        const { principal, composed } = yield* prepare(params);
        const edited = yield* slack.run(
          principal,
          Chat.updateChat({
            channel: params.channel,
            ts: params.ts,
            blocks: [...composed.blocks],
            ...(composed.text === undefined ? {} : { text: composed.text }),
          }),
        );
        return { channel: edited.channel, ts: edited.ts };
      }),

      delete_message: Effect.fn("Tools.delete_message")(function* (params) {
        yield* slack.run(yield* CurrentPrincipal, Chat.deleteChat({ channel: params.channel, ts: params.ts }));
      }),

      add_reaction: Effect.fn("Tools.add_reaction")(function* (params) {
        yield* slack.run(
          yield* CurrentPrincipal,
          Reactions.addReaction({ channel: params.channel, timestamp: params.ts, name: params.name }),
        );
      }),

      remove_reaction: Effect.fn("Tools.remove_reaction")(function* (params) {
        yield* slack.run(
          yield* CurrentPrincipal,
          Reactions.removeReaction({ channel: params.channel, timestamp: params.ts, name: params.name }),
        );
      }),
    });
  }),
);
