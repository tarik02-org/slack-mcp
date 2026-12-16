/** Search: messages and files through Slack search, channels and people through cached lists. */
import * as Conversations from "@distilled.cloud/slack/conversations";
import * as Emoji from "@distilled.cloud/slack/emoji";
import * as Search from "@distilled.cloud/slack/search";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CurrentPrincipal } from "../../auth/principal.ts";
import { MemberDirectory } from "../../mentions/MemberDirectory.ts";
import { isPublicChannel } from "../../search/visibility.ts";
import { decodeSlackChannel, decodeSlackSearchMatch } from "../../slack/shapes.ts";
import type { SlackSearchMatch } from "../../slack/shapes.ts";
import { mentionNames, toJson } from "./common.ts";
import { ToolFailure } from "./failure.ts";
import { SlackCalls } from "./SlackCalls.ts";

const dependencies = [CurrentPrincipal];
const SearchParams = Schema.Struct({
  query: Schema.String.annotate({
    description: "Slack search syntax: words, `in:#channel`, `from:@user`, `before:`/`after:` dates, `has:link`.",
  }),
  count: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  page: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  sort: Schema.optionalKey(Schema.Literals(["score", "timestamp"])),
});
const FindParams = Schema.Struct({
  query: Schema.String.annotate({ description: "Part of the name, case-insensitive." }),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});

const CompactMatch = Schema.Struct({
  text: Schema.String,
  user: Schema.NullOr(Schema.String),
  username: Schema.NullOr(Schema.String),
  channel: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.NullOr(Schema.String) })),
  ts: Schema.NullOr(Schema.String),
  /** The thread's parent, when the match is a reply. */
  thread_ts: Schema.NullOr(Schema.String),
  permalink: Schema.NullOr(Schema.String),
  /** Ids of attached files, for read_file. */
  files: Schema.optionalKey(Schema.Array(Schema.String)),
});

const FileIds = Schema.Array(Schema.Struct({ id: Schema.String }));
const decodeFileIds = Schema.decodeUnknownOption(FileIds);

/** A search match reduced to what identifies and quotes it. Slack's permalink names the thread of a reply. */
export const compactMatch = (match: SlackSearchMatch): typeof CompactMatch.Type => {
  const threadTs = match.permalink === undefined ? null : URL.parse(match.permalink)?.searchParams.get("thread_ts");
  const files = decodeFileIds(match.files);
  return {
    text: match.text ?? "",
    user: match.user ?? null,
    username: match.username ?? null,
    channel: match.channel?.id === undefined ? null : { id: match.channel.id, name: match.channel.name ?? null },
    ts: match.ts ?? null,
    thread_ts: threadTs === undefined || threadTs === null || threadTs === match.ts ? null : threadTs,
    permalink: match.permalink ?? null,
    ...(files._tag === "Some" && files.value.length > 0 ? { files: files.value.map((file) => file.id) } : {}),
  };
};

export const SearchMessages = Tool.make("search_messages", {
  description:
    "Search messages (needs search:read). Public channels only by default, like Slack's own search_public; set include_private for private channels, DMs, and group DMs too. Private results are filtered out of each page, so a page can hold fewer than `count` matches. Each match is its text, author, channel, ts (and thread_ts for a reply), and permalink; set full for Slack's whole match (blocks, attachments, files).",
  parameters: Schema.Struct({
    ...SearchParams.fields,
    include_private: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Also private channels, DMs, and group DMs (default false)." }),
    ),
    full: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Slack's whole match objects instead of the compact ones (default false).",
      }),
    ),
  }),
  success: Schema.Struct({
    matches: Schema.Array(Schema.Union([CompactMatch, Schema.Json])),
    page: Schema.Finite,
    pages: Schema.Finite,
    total: Schema.Finite,
    /** Matches of this page left out because they were not public. */
    filtered_out: Schema.Finite,
    /** Mentioned user ids → display names. */
    mentions: Schema.Record(Schema.String, Schema.String),
  }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const SearchFiles = Tool.make("search_files", {
  description: "Search files you can see (needs search:read).",
  parameters: SearchParams,
  success: Schema.Struct({ files: Schema.Json }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

const ChannelMatch = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  is_private: Schema.Boolean,
  is_member: Schema.Boolean,
  topic: Schema.String,
  purpose: Schema.String,
  num_members: Schema.NullOr(Schema.Finite),
});

export const SearchChannels = Tool.make("search_channels", {
  description: "Find public and private channels you can see by name, topic, or purpose.",
  parameters: Schema.Struct({ ...FindParams.fields, include_archived: Schema.optionalKey(Schema.Boolean) }),
  success: Schema.Struct({ channels: Schema.Array(ChannelMatch) }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

const UserMatch = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  display_name: Schema.String,
  real_name: Schema.String,
  title: Schema.String,
  is_bot: Schema.Boolean,
});

export const SearchUsers = Tool.make("search_users", {
  description: "Find people by handle, display name, real name, or title.",
  parameters: FindParams,
  success: Schema.Struct({ users: Schema.Array(UserMatch) }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

const EmojiMatch = Schema.Struct({
  name: Schema.String,
  /** The image, for custom emoji. */
  url: Schema.NullOr(Schema.String),
  /** The emoji this one aliases, if it is an alias. */
  alias_of: Schema.NullOr(Schema.String),
});

export const SearchEmojis = Tool.make("search_emojis", {
  description:
    "Find the workspace's custom emoji by name (use the name in reactions or as :name:). Standard Unicode emoji are not listed by Slack's API; use their usual names, e.g. thumbsup.",
  parameters: FindParams,
  success: Schema.Struct({ emojis: Schema.Array(EmojiMatch) }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const SearchTools = Toolkit.make(SearchMessages, SearchFiles, SearchChannels, SearchUsers, SearchEmojis);

/** Pages of `conversations.list` read per search; very large workspaces are searched partly. */
const maxChannelPages = 10;

export const SearchToolsLive = SearchTools.toLayer(
  Effect.gen(function* () {
    const slack = yield* SlackCalls;
    const members = yield* MemberDirectory;

    return SearchTools.of({
      search_emojis: Effect.fn("Tools.search_emojis")(function* (params) {
        const answer = yield* slack.run(yield* CurrentPrincipal, Emoji.listEmoji({}));
        const needle = params.query.toLowerCase().replaceAll(":", "");
        const emojis = Object.entries(answer.emoji)
          .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[0].includes(needle))
          .slice(0, params.limit ?? 50)
          .map(([name, value]) => ({
            name,
            url: value.startsWith("alias:") ? null : value,
            alias_of: value.startsWith("alias:") ? value.slice("alias:".length) : null,
          }));
        return { emojis };
      }),

      search_messages: Effect.fn("Tools.search_messages")(function* (params) {
        const answer = yield* slack.run(
          yield* CurrentPrincipal,
          Search.searchMessages({
            query: params.query,
            count: params.count ?? 20,
            ...(params.page === undefined ? {} : { page: params.page }),
            ...(params.sort === undefined ? {} : { sort: params.sort }),
          }),
        );
        const rawMatches = answer.messages?.matches ?? [];
        const entries = rawMatches.map((raw) => ({ raw, parsed: Option.getOrUndefined(decodeSlackSearchMatch(raw)) }));
        const kept =
          params.include_private === true ? entries : entries.filter((entry) => isPublicChannel(entry.parsed?.channel));
        const paging = answer.messages?.paging;
        const directory = yield* Effect.flatMap(slack.userToken(yield* CurrentPrincipal), members.forToken);
        const matches =
          params.full === true
            ? yield* Effect.forEach(kept, (entry) => toJson(entry.raw))
            : kept.map((entry) => compactMatch(entry.parsed ?? {}));
        return {
          matches,
          page: paging?.page ?? params.page ?? 1,
          pages: paging?.pages ?? 1,
          total: paging?.total ?? answer.messages?.total ?? kept.length,
          filtered_out: entries.length - kept.length,
          mentions: mentionNames(
            kept.map((entry) => entry.parsed?.text),
            directory,
          ),
        };
      }),

      search_files: Effect.fn("Tools.search_files")(function* (params) {
        const answer = yield* slack.run(
          yield* CurrentPrincipal,
          Search.searchFiles({
            query: params.query,
            count: params.count ?? 20,
            ...(params.page === undefined ? {} : { page: params.page }),
            ...(params.sort === undefined ? {} : { sort: params.sort }),
          }),
        );
        return { files: yield* toJson(answer.files ?? null) };
      }),

      search_channels: Effect.fn("Tools.search_channels")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const needle = params.query.toLowerCase();
        const limit = params.limit ?? 20;
        const found: Array<typeof ChannelMatch.Type> = [];
        let cursor: string | undefined;
        for (let page = 0; page < maxChannelPages && found.length < limit; page++) {
          const answer = yield* slack.run(
            principal,
            Conversations.listConversations({
              limit: 1000,
              types: "public_channel,private_channel",
              exclude_archived: params.include_archived !== true,
              ...(cursor === undefined ? {} : { cursor }),
            }),
          );
          for (const raw of answer.channels) {
            const parsed = decodeSlackChannel(raw);
            if (Option.isNone(parsed)) {
              continue;
            }
            const channel = parsed.value;
            const text = [channel.name, channel.topic?.value, channel.purpose?.value].join(" ").toLowerCase();
            if (channel.id !== undefined && text.includes(needle)) {
              found.push({
                id: channel.id,
                name: channel.name ?? "",
                is_private: channel.is_private === true,
                is_member: channel.is_member === true,
                topic: channel.topic?.value ?? "",
                purpose: channel.purpose?.value ?? "",
                num_members: channel.num_members ?? null,
              });
            }
          }
          cursor = answer.response_metadata?.next_cursor;
          if (cursor === undefined || cursor === "") {
            break;
          }
        }
        return { channels: found.slice(0, limit) };
      }),

      search_users: Effect.fn("Tools.search_users")(function* (params) {
        const directory = yield* Effect.flatMap(slack.userToken(yield* CurrentPrincipal), members.forToken);
        const needle = params.query.toLowerCase();
        const users = directory.members
          .filter((member) =>
            [member.name, member.displayName, member.realName, member.title].some((field) =>
              field.toLowerCase().includes(needle),
            ),
          )
          .slice(0, params.limit ?? 20)
          .map((member) => ({
            id: member.id,
            name: member.name,
            display_name: member.displayName,
            real_name: member.realName,
            title: member.title,
            is_bot: member.isBot,
          }));
        return { users };
      }),
    });
  }),
);
