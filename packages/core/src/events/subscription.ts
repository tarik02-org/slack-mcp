/** What a subscription listens to, and whether an event belongs to it. */
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

import type { SlackEvent } from "./event.ts";

export const Target = Schema.Union([
  /** Every message, edit, reaction, and join in one conversation. */
  Schema.TaggedStruct("Channel", { channel: Schema.String }),
  /** The thread's parent and its replies, their edits and deletions, and reactions to the parent. */
  Schema.TaggedStruct("Thread", { channel: Schema.String, threadTs: Schema.String }),
  /** Messages that mention the subscriber, in any conversation the token can see. */
  Schema.TaggedStruct("Mentions", {}),
  /** Messages in the subscriber's direct messages. */
  Schema.TaggedStruct("DirectMessages", {}),
  /**
   * Everything addressed to the subscriber: direct messages, mentions, replies in threads they took
   * part in since subscribing, and reactions to their messages.
   */
  Schema.TaggedStruct("AddressedToMe", {}),
]);
export type Target = typeof Target.Type;

export const Filters = Schema.Struct({
  /** Deliver the subscriber's own messages and reactions too. */
  includeOwn: Schema.Boolean,
});
export type Filters = typeof Filters.Type;

/** Who subscribed: the Slack user whose token the subscription runs on. */
export interface Viewer {
  readonly teamId: string;
  readonly userId: string;
}

const channelOf: (event: SlackEvent) => string | undefined = Match.type<SlackEvent>().pipe(
  Match.discriminatorsExhaustive("type")({
    message: (event) => event.channel,
    reaction_added: (event) => event.item.channel,
    reaction_removed: (event) => event.item.channel,
    app_mention: (event) => event.channel,
    member_joined_channel: (event) => event.channel,
  }),
);

/** The Slack user who caused the event. */
const actorOf: (event: SlackEvent) => string | undefined = Match.type<SlackEvent>().pipe(
  Match.discriminatorsExhaustive("type")({
    message: (event) => event.user ?? event.message?.user,
    reaction_added: (event) => event.user,
    reaction_removed: (event) => event.user,
    app_mention: (event) => event.user,
    member_joined_channel: (event) => event.user,
  }),
);

/** The thread roots and message timestamps the event touches. */
const timestampsOf: (event: SlackEvent) => ReadonlyArray<string> = Match.type<SlackEvent>().pipe(
  Match.discriminatorsExhaustive("type")({
    message: (event) =>
      [
        event.ts,
        event.thread_ts,
        event.message?.ts,
        event.message?.thread_ts,
        event.previous_message?.thread_ts,
        event.deleted_ts,
      ].filter((ts) => ts !== undefined),
    reaction_added: (event) => (event.item.ts === undefined ? [] : [event.item.ts]),
    reaction_removed: (event) => (event.item.ts === undefined ? [] : [event.item.ts]),
    app_mention: (event) => [event.ts, ...(event.thread_ts === undefined ? [] : [event.thread_ts])],
    member_joined_channel: () => [],
  }),
);

const textOf = (event: SlackEvent) =>
  event.type === "message"
    ? (event.text ?? event.message?.text)
    : event.type === "app_mention"
      ? event.text
      : undefined;

const isDirectMessage = (event: SlackEvent) => event.type === "message" && event.channel_type === "im";

/** Whether `event` belongs to a subscription of `viewer` on `target`. */
export const matches = (target: Target, filters: Filters, viewer: Viewer, event: SlackEvent): boolean => {
  if (!filters.includeOwn && actorOf(event) === viewer.userId) {
    return false;
  }
  return Match.value(target).pipe(
    Match.tagsExhaustive({
      Channel: (channel) => channelOf(event) === channel.channel,
      Thread: (thread) => channelOf(event) === thread.channel && timestampsOf(event).includes(thread.threadTs),
      Mentions: () => mentions(event, viewer),
      DirectMessages: () => isDirectMessage(event),
      AddressedToMe: () => isDirectMessage(event) || mentions(event, viewer),
    }),
  );
};

const mentions = (event: SlackEvent, viewer: Viewer) => textOf(event)?.includes(`<@${viewer.userId}>`) === true;

/** Threads a subscription remembers the subscriber taking part in, as `channel:thread_ts`, newest last. */
export type ThreadMemory = ReadonlyArray<string>;

const memoryCapacity = 500;

const threadKey = (channel: string, ts: string) => `${channel}:${ts}`;

const remember = (memory: ThreadMemory, key: string): ThreadMemory =>
  [...memory.filter((entry) => entry !== key), key].slice(-memoryCapacity);

/** The thread a message belongs to; a top-level message is the root of the thread it may start. */
const threadOf = (event: SlackEvent) =>
  event.type === "message"
    ? threadKey(event.channel, event.thread_ts ?? event.message?.thread_ts ?? event.message?.ts ?? event.ts)
    : undefined;

export interface Routed {
  readonly matched: boolean;
  readonly memory: ThreadMemory;
}

/**
 * Whether `event` belongs to the subscription, and what it remembers afterwards. Only
 * `AddressedToMe` keeps memory: threads the subscriber posted or was mentioned in.
 */
export const route = (
  target: Target,
  filters: Filters,
  viewer: Viewer,
  memory: ThreadMemory,
  event: SlackEvent,
): Routed => {
  if (target._tag !== "AddressedToMe") {
    return { matched: matches(target, filters, viewer, event), memory };
  }
  const thread = threadOf(event);
  const own = actorOf(event) === viewer.userId;
  const involved = own || mentions(event, viewer);
  const next = thread !== undefined && involved ? remember(memory, thread) : memory;
  const inThread = thread !== undefined && memory.includes(thread);
  const reactionToMine =
    (event.type === "reaction_added" || event.type === "reaction_removed") && event.item_user === viewer.userId;
  const addressed = isDirectMessage(event) || mentions(event, viewer) || inThread || reactionToMine;
  return { matched: addressed && (filters.includeOwn || !own), memory: next };
};
