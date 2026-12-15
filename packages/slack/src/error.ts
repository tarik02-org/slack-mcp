import * as Schema from "effect/Schema";

/** What every refusal carries: the Web API method and Slack's stable error code, never the payload. */
const refusalFields = {
  message: Schema.String,
  method: Schema.String,
  code: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
};

/** The token is missing, invalid, expired, or revoked. */
export class SlackUnauthorized extends Schema.TaggedError<SlackUnauthorized, { readonly brand: unique symbol }>()(
  "SlackUnauthorized",
  refusalFields,
) {}

/** The token lacks a scope or the user may not act on the target. */
export class SlackForbidden extends Schema.TaggedError<SlackForbidden, { readonly brand: unique symbol }>()(
  "SlackForbidden",
  {
    ...refusalFields,
    needed: Schema.optionalKey(Schema.String),
  },
) {}

/** The channel, message, user, or file does not exist or is not visible. */
export class SlackNotFound extends Schema.TaggedError<SlackNotFound, { readonly brand: unique symbol }>()(
  "SlackNotFound",
  refusalFields,
) {}

/** Slack rejected the arguments. */
export class SlackInvalidRequest extends Schema.TaggedError<SlackInvalidRequest, { readonly brand: unique symbol }>()(
  "SlackInvalidRequest",
  refusalFields,
) {}

/** Slack asks the caller to slow down (HTTP 429 or `ratelimited`). */
export class SlackRateLimited extends Schema.TaggedError<SlackRateLimited, { readonly brand: unique symbol }>()(
  "SlackRateLimited",
  {
    ...refusalFields,
    retryAfterMillis: Schema.optionalKey(Schema.Finite),
  },
) {}

/** Slack failed on its side; the call may succeed when retried. */
export class SlackServerError extends Schema.TaggedError<SlackServerError, { readonly brand: unique symbol }>()(
  "SlackServerError",
  refusalFields,
) {}

/** Any other `ok: false` answer, with its code. */
export class SlackRefused extends Schema.TaggedError<SlackRefused, { readonly brand: unique symbol }>()(
  "SlackRefused",
  refusalFields,
) {}

/** An HTTP status the Web API does not use for answers. */
export class SlackUnexpectedStatus extends Schema.TaggedError<
  SlackUnexpectedStatus,
  { readonly brand: unique symbol }
>()("SlackUnexpectedStatus", {
  message: Schema.String,
  method: Schema.String,
  status: Schema.Finite,
}) {}

export type SlackApiError =
  | SlackUnauthorized
  | SlackForbidden
  | SlackNotFound
  | SlackInvalidRequest
  | SlackRateLimited
  | SlackServerError
  | SlackRefused
  | SlackUnexpectedStatus;

type Kind = "Unauthorized" | "Forbidden" | "NotFound" | "InvalidRequest" | "RateLimited" | "ServerError";

const kinds: ReadonlyMap<string, Kind> = new Map<string, Kind>([
  ["not_authed", "Unauthorized"],
  ["invalid_auth", "Unauthorized"],
  ["token_expired", "Unauthorized"],
  ["token_revoked", "Unauthorized"],
  ["account_inactive", "Unauthorized"],
  ["missing_scope", "Forbidden"],
  ["no_permission", "Forbidden"],
  ["restricted_action", "Forbidden"],
  ["not_in_channel", "Forbidden"],
  ["cant_update_message", "Forbidden"],
  ["cant_delete_message", "Forbidden"],
  ["channel_not_found", "NotFound"],
  ["thread_not_found", "NotFound"],
  ["message_not_found", "NotFound"],
  ["user_not_found", "NotFound"],
  ["file_not_found", "NotFound"],
  ["canvas_not_found", "NotFound"],
  ["no_reaction", "NotFound"],
  ["invalid_arguments", "InvalidRequest"],
  ["invalid_arg_name", "InvalidRequest"],
  ["invalid_array_arg", "InvalidRequest"],
  ["invalid_form_data", "InvalidRequest"],
  ["invalid_blocks", "InvalidRequest"],
  ["invalid_blocks_format", "InvalidRequest"],
  ["msg_too_long", "InvalidRequest"],
  ["no_text", "InvalidRequest"],
  ["too_many_attachments", "InvalidRequest"],
  ["ratelimited", "RateLimited"],
  ["rate_limited", "RateLimited"],
  ["internal_error", "ServerError"],
  ["fatal_error", "ServerError"],
  ["service_unavailable", "ServerError"],
]);

export interface Refusal {
  readonly method: string;
  readonly code: string;
  readonly requestId: string | undefined;
  readonly needed: string | undefined;
  readonly retryAfterMillis: number | undefined;
}

interface Base {
  readonly message: string;
  readonly method: string;
  readonly code: string;
  readonly requestId?: string;
}

const byKind: { readonly [K in Kind]: (base: Base, refusal: Refusal) => SlackApiError } = {
  Unauthorized: (base) => new SlackUnauthorized(base),
  Forbidden: (base, refusal) =>
    new SlackForbidden({ ...base, ...(refusal.needed === undefined ? {} : { needed: refusal.needed }) }),
  NotFound: (base) => new SlackNotFound(base),
  InvalidRequest: (base) => new SlackInvalidRequest(base),
  RateLimited: (base, refusal) =>
    new SlackRateLimited({
      ...base,
      ...(refusal.retryAfterMillis === undefined ? {} : { retryAfterMillis: refusal.retryAfterMillis }),
    }),
  ServerError: (base) => new SlackServerError(base),
};

/** The tagged error for an `ok: false` answer, chosen by Slack's error code. */
export const fromRefusal = (refusal: Refusal): SlackApiError => {
  const base: Base = {
    message: `${refusal.method}: ${refusal.code}`,
    method: refusal.method,
    code: refusal.code,
    ...(refusal.requestId === undefined ? {} : { requestId: refusal.requestId }),
  };
  const kind = kinds.get(refusal.code);
  return kind === undefined ? new SlackRefused(base) : byKind[kind](base, refusal);
};
