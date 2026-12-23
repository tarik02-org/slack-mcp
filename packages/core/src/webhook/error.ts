import * as Schema from "effect/Schema";

/** The webhook cannot be created or changed as asked; `reason` says what to change. */
export class WebhookRejected extends Schema.TaggedError<WebhookRejected, { readonly brand: unique symbol }>()(
  "WebhookRejected",
  {
    message: Schema.String,
    reason: Schema.Literals([
      "InvalidUrl",
      "InsecureScheme",
      "BlockedAddress",
      "Unreachable",
      "TooManyWebhooks",
      "InvalidSecret",
    ]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

/** No webhook with this id belongs to the caller. */
export class WebhookNotFound extends Schema.TaggedError<WebhookNotFound, { readonly brand: unique symbol }>()(
  "WebhookNotFound",
  { message: Schema.String, id: Schema.String },
) {}

/** The claim link is unknown, used, or expired. */
export class ClaimInvalid extends Schema.TaggedError<ClaimInvalid, { readonly brand: unique symbol }>()(
  "ClaimInvalid",
  { message: Schema.String },
) {}
