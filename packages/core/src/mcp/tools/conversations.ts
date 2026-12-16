/** Conversations and their members: create a channel or open a DM, list members, a user's channels, reactions. */
import * as Conversations from "@distilled.cloud/slack/conversations";
import * as Reactions from "@distilled.cloud/slack/reactions";
import * as Users from "@distilled.cloud/slack/users";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CurrentPrincipal } from "../../auth/principal.ts";
import { decodeSlackChannel, decodeSlackReactionsMessage } from "../../slack/shapes.ts";
import { toJson } from "./common.ts";
import { invalid, ToolFailure } from "./failure.ts";
import { SlackCalls } from "./SlackCalls.ts";

const dependencies = [CurrentPrincipal];
const Page = {
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))),
  cursor: Schema.optionalKey(Schema.String),
};
const nextCursor = (metadata: { readonly next_cursor?: string | undefined } | undefined) =>
  metadata?.next_cursor === undefined || metadata.next_cursor === "" ? null : metadata.next_cursor;

export const CreateConversation = Tool.make("create_conversation", {
  description:
    "Create a channel (`name`, optionally private, inviting `users`), or, with only `users`, open a DM (one user) or group DM (2–8 users).",
  parameters: Schema.Struct({
    name: Schema.optionalKey(
      Schema.String.annotate({ description: "Channel name: lowercase, no spaces, ≤ 80 chars." }),
    ),
    is_private: Schema.optionalKey(Schema.Boolean),
    users: Schema.optionalKey(Schema.Array(Schema.String).annotate({ description: "User ids (U…)." })),
  }),
  success: Schema.Struct({ channel: Schema.Json }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const ListChannelMembers = Tool.make("list_channel_members", {
  description: "User ids of a conversation's members, paged.",
  parameters: Schema.Struct({ channel: Schema.String, ...Page }),
  success: Schema.Struct({ members: Schema.Array(Schema.String), next_cursor: Schema.NullOr(Schema.String) }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const ListUserChannels = Tool.make("list_user_channels", {
  description:
    "Conversations a user is in (default: you). For someone else, Slack shows only conversations you can see too.",
  parameters: Schema.Struct({
    user: Schema.optionalKey(Schema.String),
    types: Schema.optionalKey(
      Schema.String.annotate({ description: "Comma list of public_channel, private_channel, mpim, im (default all)." }),
    ),
    include_archived: Schema.optionalKey(Schema.Boolean),
    ...Page,
  }),
  success: Schema.Struct({ channels: Schema.Json, next_cursor: Schema.NullOr(Schema.String) }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const GetReactions = Tool.make("get_reactions", {
  description: "Emoji reactions on a message, with who reacted.",
  parameters: Schema.Struct({ channel: Schema.String, ts: Schema.String }),
  success: Schema.Struct({ reactions: Schema.Json }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const ConversationTools = Toolkit.make(CreateConversation, ListChannelMembers, ListUserChannels, GetReactions);

export const ConversationToolsLive = ConversationTools.toLayer(
  Effect.gen(function* () {
    const slack = yield* SlackCalls;

    return ConversationTools.of({
      create_conversation: Effect.fn("Tools.create_conversation")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const users = params.users ?? [];
        if (params.name === undefined) {
          if (users.length === 0 || users.length > 8) {
            return yield* invalid("give a channel `name`, or 1–8 `users` for a DM or group DM");
          }
          const opened = yield* slack.run(
            principal,
            Conversations.conversationsOpen({ users: users.join(","), return_im: true }),
          );
          return { channel: yield* toJson(opened.channel ?? null) };
        }
        const created = yield* slack.run(
          principal,
          Conversations.createConversation({
            name: params.name,
            ...(params.is_private === undefined ? {} : { is_private: params.is_private }),
          }),
        );
        const createdChannel = Option.getOrUndefined(decodeSlackChannel(created.channel));
        if (users.length > 0 && createdChannel?.id !== undefined) {
          yield* slack.run(
            principal,
            Conversations.inviteConversation({ channel: createdChannel.id, users: users.join(",") }),
          );
        }
        return { channel: yield* toJson(created.channel) };
      }),

      list_channel_members: Effect.fn("Tools.list_channel_members")(function* (params) {
        const answer = yield* slack.run(
          yield* CurrentPrincipal,
          Conversations.conversationsMembers({
            channel: params.channel,
            limit: params.limit ?? 200,
            ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
          }),
        );
        return { members: answer.members, next_cursor: nextCursor(answer.response_metadata) };
      }),

      list_user_channels: Effect.fn("Tools.list_user_channels")(function* (params) {
        const answer = yield* slack.run(
          yield* CurrentPrincipal,
          Users.usersConversations({
            types: params.types ?? "public_channel,private_channel,mpim,im",
            exclude_archived: params.include_archived !== true,
            limit: params.limit ?? 200,
            ...(params.user === undefined ? {} : { user: params.user }),
            ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
          }),
        );
        return {
          channels: yield* toJson(answer.channels),
          next_cursor: nextCursor(answer.response_metadata),
        };
      }),

      get_reactions: Effect.fn("Tools.get_reactions")(function* (params) {
        const answer = yield* slack.run(
          yield* CurrentPrincipal,
          Reactions.getReaction({ channel: params.channel, timestamp: params.ts, full: true }),
        );
        const message = Option.getOrUndefined(decodeSlackReactionsMessage(answer.message));
        return { reactions: message?.reactions ?? [] };
      }),
    });
  }),
);
