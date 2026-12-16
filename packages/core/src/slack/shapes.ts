/**
 * Narrow schemas for fields read out of `@distilled.cloud/slack`'s opaque `unknown` items
 * (`members`, `channels`, `messages`, `matches`, `user`, `file`). Unknown fields are ignored, so
 * extra Slack fields never break decoding.
 */
import * as Schema from "effect/Schema";

export const SlackUser = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  real_name: Schema.optionalKey(Schema.String),
  deleted: Schema.optionalKey(Schema.Boolean),
  is_bot: Schema.optionalKey(Schema.Boolean),
  profile: Schema.optionalKey(
    Schema.Struct({
      display_name: Schema.optionalKey(Schema.String),
      real_name: Schema.optionalKey(Schema.String),
      title: Schema.optionalKey(Schema.String),
      email: Schema.optionalKey(Schema.String),
      image_72: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type SlackUser = typeof SlackUser.Type;
export const decodeSlackUser = Schema.decodeUnknownOption(SlackUser);

export const SlackChannel = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  is_private: Schema.optionalKey(Schema.Boolean),
  is_member: Schema.optionalKey(Schema.Boolean),
  topic: Schema.optionalKey(Schema.Struct({ value: Schema.optionalKey(Schema.String) })),
  purpose: Schema.optionalKey(Schema.Struct({ value: Schema.optionalKey(Schema.String) })),
  num_members: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});
export type SlackChannel = typeof SlackChannel.Type;
export const decodeSlackChannel = Schema.decodeUnknownOption(SlackChannel);

export const SlackMessageText = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
});
export const decodeSlackMessageText = Schema.decodeUnknownOption(SlackMessageText);

export const SlackReactionsMessage = Schema.Struct({
  reactions: Schema.optionalKey(Schema.Json),
});
export const decodeSlackReactionsMessage = Schema.decodeUnknownOption(SlackReactionsMessage);

export const SlackSearchMatch = Schema.StructWithRest(
  Schema.Struct({
    text: Schema.optionalKey(Schema.String),
    user: Schema.optionalKey(Schema.NullOr(Schema.String)),
    username: Schema.optionalKey(Schema.NullOr(Schema.String)),
    channel: Schema.optionalKey(
      Schema.Struct({
        id: Schema.optionalKey(Schema.String),
        name: Schema.optionalKey(Schema.String),
        is_private: Schema.optionalKey(Schema.Boolean),
        is_im: Schema.optionalKey(Schema.Boolean),
        is_mpim: Schema.optionalKey(Schema.Boolean),
        is_group: Schema.optionalKey(Schema.Boolean),
        is_shared: Schema.optionalKey(Schema.Boolean),
        is_ext_shared: Schema.optionalKey(Schema.Boolean),
      }),
    ),
    ts: Schema.optionalKey(Schema.String),
    permalink: Schema.optionalKey(Schema.String),
    files: Schema.optionalKey(Schema.Unknown),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
export type SlackSearchMatch = typeof SlackSearchMatch.Type;
export const decodeSlackSearchMatch = Schema.decodeUnknownOption(SlackSearchMatch);

export const decodeJson = Schema.decodeUnknownEffect(Schema.Json);
export const decodeJsonOption = Schema.decodeUnknownOption(Schema.Json);
