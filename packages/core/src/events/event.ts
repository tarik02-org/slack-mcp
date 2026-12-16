/** The subset of Slack's Events API this server routes, decoded from `event_callback` payloads. */
import * as Schema from "effect/Schema";

const Edited = Schema.Struct({
  ts: Schema.String,
  user: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  thread_ts: Schema.optionalKey(Schema.String),
});

export const MessageEvent = Schema.Struct({
  type: Schema.Literal("message"),
  /** Absent for a new message; `message_changed`, `message_deleted`, `bot_message`, … otherwise. */
  subtype: Schema.optionalKey(Schema.String),
  channel: Schema.String,
  channel_type: Schema.optionalKey(Schema.String),
  user: Schema.optionalKey(Schema.String),
  bot_id: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  ts: Schema.String,
  thread_ts: Schema.optionalKey(Schema.String),
  blocks: Schema.optionalKey(Schema.Json),
  /** `message_changed`: the message after the edit. */
  message: Schema.optionalKey(Edited),
  /** `message_changed` and `message_deleted`: the message before. */
  previous_message: Schema.optionalKey(Edited),
  deleted_ts: Schema.optionalKey(Schema.String),
});

const reaction = {
  user: Schema.String,
  reaction: Schema.String,
  item_user: Schema.optionalKey(Schema.String),
  item: Schema.Struct({
    type: Schema.String,
    channel: Schema.optionalKey(Schema.String),
    ts: Schema.optionalKey(Schema.String),
  }),
  event_ts: Schema.String,
};
export const ReactionAddedEvent = Schema.Struct({ type: Schema.Literal("reaction_added"), ...reaction });
export const ReactionRemovedEvent = Schema.Struct({ type: Schema.Literal("reaction_removed"), ...reaction });

export const AppMentionEvent = Schema.Struct({
  type: Schema.Literal("app_mention"),
  user: Schema.optionalKey(Schema.String),
  text: Schema.String,
  ts: Schema.String,
  channel: Schema.String,
  thread_ts: Schema.optionalKey(Schema.String),
});

export const MemberJoinedChannelEvent = Schema.Struct({
  type: Schema.Literal("member_joined_channel"),
  user: Schema.String,
  channel: Schema.String,
  channel_type: Schema.optionalKey(Schema.String),
  inviter: Schema.optionalKey(Schema.String),
});

export const SlackEvent = Schema.Union([
  MessageEvent,
  ReactionAddedEvent,
  ReactionRemovedEvent,
  AppMentionEvent,
  MemberJoinedChannelEvent,
]);
export type SlackEvent = typeof SlackEvent.Type;

export const Authorization = Schema.Struct({
  user_id: Schema.String,
  team_id: Schema.NullOr(Schema.String),
  enterprise_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  is_bot: Schema.Boolean,
});

export const EventCallback = Schema.Struct({
  type: Schema.Literal("event_callback"),
  team_id: Schema.String,
  api_app_id: Schema.String,
  event_id: Schema.String,
  event_time: Schema.Finite,
  event: SlackEvent,
  /** One installation the event is visible to; Slack lists at most one here. */
  authorizations: Schema.optionalKey(Schema.Array(Authorization)),
  /** Pass to `apps.event.authorizations.list` for every installation the event is visible to. */
  event_context: Schema.optionalKey(Schema.String),
});
export type EventCallback = typeof EventCallback.Type;

/** `None` for event types outside the subset: they are dropped, not errors. */
export const decodeEventCallback = Schema.decodeUnknownOption(EventCallback);
export const encodeSlackEventJson = Schema.encodeEffect(Schema.fromJsonString(SlackEvent));
