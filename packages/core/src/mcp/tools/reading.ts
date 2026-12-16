/** Reading channels, threads, and people. Messages come back as Slack sends them, plus mention names. */
import * as Conversations from "@distilled.cloud/slack/conversations";
import * as Users from "@distilled.cloud/slack/users";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CurrentPrincipal } from "../../auth/principal.ts";
import { MemberDirectory } from "../../mentions/MemberDirectory.ts";
import { decodeSlackMessageText } from "../../slack/shapes.ts";
import { mentionNames, toJson } from "./common.ts";
import { ToolFailure } from "./failure.ts";
import { SlackCalls } from "./SlackCalls.ts";

const dependencies = [CurrentPrincipal];
const Page = Schema.Struct({
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  cursor: Schema.optionalKey(Schema.String.annotate({ description: "`next_cursor` of the previous page." })),
});
const Messages = Schema.Struct({
  messages: Schema.Json,
  has_more: Schema.Boolean,
  next_cursor: Schema.NullOr(Schema.String),
  /** Mentioned user ids → display names. */
  mentions: Schema.Record(Schema.String, Schema.String),
});

export const ReadChannel = Tool.make("read_channel", {
  description: "Recent messages of a channel or DM, newest first. Use `oldest`/`latest` (ts) to bound the window.",
  parameters: Schema.Struct({
    channel: Schema.String,
    ...Page.fields,
    oldest: Schema.optionalKey(Schema.String),
    latest: Schema.optionalKey(Schema.String),
  }),
  success: Messages,
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const ReadThread = Tool.make("read_thread", {
  description: "A thread: the parent message and its replies, oldest first.",
  parameters: Schema.Struct({ channel: Schema.String, thread_ts: Schema.String, ...Page.fields }),
  success: Messages,
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const ReadUser = Tool.make("read_user", {
  description:
    "A person: account (users.info) and full profile (users.profile.get, with custom fields). Without the users.profile:read scope, `profile` is left out; the account still carries the basic profile.",
  parameters: Schema.Struct({ user: Schema.String.annotate({ description: "User id (U…)." }) }),
  success: Schema.Struct({ user: Schema.Json, profile: Schema.optionalKey(Schema.Json) }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const ReadingTools = Toolkit.make(ReadChannel, ReadThread, ReadUser);

const nextCursor = (metadata: { readonly next_cursor?: string | undefined } | undefined) =>
  metadata?.next_cursor === undefined || metadata.next_cursor === "" ? null : metadata.next_cursor;

const messageTexts = (messages: ReadonlyArray<unknown>) =>
  messages.map((message) => Option.getOrUndefined(decodeSlackMessageText(message))?.text);

export const ReadingToolsLive = ReadingTools.toLayer(
  Effect.gen(function* () {
    const slack = yield* SlackCalls;
    const members = yield* MemberDirectory;

    const names = Effect.fnUntraced(function* (texts: ReadonlyArray<string | undefined>) {
      const directory = yield* Effect.flatMap(slack.userToken(yield* CurrentPrincipal), members.forToken);
      return mentionNames(texts, directory);
    });

    return ReadingTools.of({
      read_channel: Effect.fn("Tools.read_channel")(function* (params) {
        const answer = yield* slack.run(
          yield* CurrentPrincipal,
          Conversations.conversationsHistory({
            channel: params.channel,
            limit: params.limit ?? 50,
            ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
            ...(params.oldest === undefined ? {} : { oldest: params.oldest }),
            ...(params.latest === undefined ? {} : { latest: params.latest }),
          }),
        );
        return {
          messages: yield* toJson(answer.messages),
          has_more: answer.has_more,
          next_cursor: nextCursor(answer.response_metadata),
          mentions: yield* names(messageTexts(answer.messages)),
        };
      }),

      read_thread: Effect.fn("Tools.read_thread")(function* (params) {
        const answer = yield* slack.run(
          yield* CurrentPrincipal,
          Conversations.conversationsReplies({
            channel: params.channel,
            ts: params.thread_ts,
            limit: params.limit ?? 100,
            ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
          }),
        );
        return {
          messages: yield* toJson(answer.messages),
          has_more: answer.has_more === true,
          next_cursor: nextCursor(answer.response_metadata),
          mentions: yield* names(messageTexts(answer.messages)),
        };
      }),

      read_user: Effect.fn("Tools.read_user")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const user = yield* slack.run(principal, Users.usersInfo({ user: params.user }));
        const account = yield* toJson(user.user ?? null);
        return yield* slack.run(principal, Users.getProfile({ user: params.user, include_labels: true })).pipe(
          Effect.flatMap((profile) => toJson(profile.profile)),
          Effect.map((profile) => ({ user: account, profile })),
          // A sign-in without users.profile:read still answers what users.info knows.
          Effect.catchIf(
            (failure) => failure.code === "missing_scope",
            () => Effect.succeed({ user: account }),
          ),
        );
      }),
    });
  }),
);
