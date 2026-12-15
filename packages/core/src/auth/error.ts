import * as Schema from "effect/Schema";

/** Passthrough mode is turned off in the configuration. */
export class PassthroughDisabled extends Schema.TaggedError<PassthroughDisabled, { readonly brand: unique symbol }>()(
  "PassthroughDisabled",
  { message: Schema.String },
) {}

/** Slack does not accept the token (`auth.test` refused it). */
export class InvalidSlackToken extends Schema.TaggedError<InvalidSlackToken, { readonly brand: unique symbol }>()(
  "InvalidSlackToken",
  { message: Schema.String },
) {}

/** The token belongs to an app outside `passthrough.allowedApps`. */
export class AppNotAllowed extends Schema.TaggedError<AppNotAllowed, { readonly brand: unique symbol }>()(
  "AppNotAllowed",
  { message: Schema.String },
) {}

/** The token or the client address is over its request rate. */
export class TooManyRequests extends Schema.TaggedError<TooManyRequests, { readonly brand: unique symbol }>()(
  "TooManyRequests",
  { message: Schema.String, retryAfterMillis: Schema.Finite },
) {}

/** Slack could not be asked about the token. */
export class SlackUnavailable extends Schema.TaggedError<SlackUnavailable, { readonly brand: unique symbol }>()(
  "SlackUnavailable",
  { message: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

export type PassthroughRejection =
  | PassthroughDisabled
  | InvalidSlackToken
  | AppNotAllowed
  | TooManyRequests
  | SlackUnavailable;
