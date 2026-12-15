/** A Web API method as data, and the one way to run it against the configured `SlackClient`. */
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as UrlParams from "effect/http/UrlParams";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { fromRefusal, SlackRateLimited, SlackUnexpectedStatus } from "./error.ts";
import { SlackClient } from "./SlackClient.ts";
import { observe } from "./telemetry.ts";

/** A payload as Slack receives it: each field becomes one form field. */
export type Payload = { readonly [field: string]: Schema.Json };

export interface Endpoint<P, S> {
  /** `chat.postMessage`. */
  readonly method: string;
  readonly encodePayload: (payload: P) => Effect.Effect<Payload, Schema.SchemaError>;
  readonly decodeSuccess: (body: Schema.Json) => Effect.Effect<S, Schema.SchemaError>;
}

export interface Definition<P extends Schema.Codec<unknown, Payload>, S extends Schema.Codec<unknown, unknown>> {
  readonly method: string;
  readonly payload: P;
  readonly success: S;
}

/** Builds the payload encoder and the success decoder once, when the endpoint module loads. */
export const make = <P extends Schema.Codec<unknown, Payload>, S extends Schema.Codec<unknown, unknown>>(
  definition: Definition<P, S>,
): Endpoint<P["Type"], S["Type"]> => ({
  method: definition.method,
  encodePayload: Schema.encodeEffect(definition.payload),
  decodeSuccess: Schema.decodeUnknownEffect(definition.success),
});

const Refusal = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.String,
  needed: Schema.optionalKey(Schema.String),
});
const decodeRefusal = Schema.decodeUnknownOption(Refusal);
const encodeJsonString = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

/**
 * The Web API takes form fields; structured values (blocks, attachments, metadata) travel as JSON
 * text in their field, as Slack's own SDK sends them.
 */
const toForm = Effect.fnUntraced(function* (payload: Payload) {
  const fields: Array<readonly [string, string]> = [];
  for (const [name, value] of Object.entries(payload)) {
    if (value === null) {
      continue;
    }
    if (typeof value === "string") {
      fields.push([name, value]);
    } else if (typeof value === "number" || typeof value === "boolean") {
      fields.push([name, `${value}`]);
    } else {
      fields.push([name, yield* encodeJsonString(value)]);
    }
  }
  return UrlParams.make(fields);
});

const retryAfterMillis = (response: HttpClientResponse.HttpClientResponse) => {
  const seconds = Number(response.headers["retry-after"]);
  return Number.isFinite(seconds) ? seconds * 1000 : undefined;
};

/**
 * Slack sends `null` for optional fields it has nothing for (`"enterprise": null`), where the SDK's
 * types, and so these schemas, expect the key to be absent. No schema here accepts `null`, so object
 * keys holding it are dropped before decoding.
 */
export const withoutNulls = (value: Schema.Json): Schema.Json =>
  Array.isArray(value)
    ? value.map(withoutNulls)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .filter((entry) => entry[1] !== null)
            .map(([key, inner]) => [key, withoutNulls(inner)]),
        )
      : value;

/** Runs `endpoint` with `payload`: Slack's `ok: false` answers fail with their tagged error. */
export const execute = Effect.fnUntraced(
  function* <P, S>(endpoint: Endpoint<P, S>, payload: P) {
    const client = yield* SlackClient;
    const form = yield* toForm(yield* endpoint.encodePayload(payload));
    const response = yield* client.execute(
      HttpClientRequest.post(endpoint.method).pipe(HttpClientRequest.bodyUrlParams(form)),
    );
    const requestId = response.headers["x-slack-req-id"];

    const body = yield* response.pipe(
      HttpClientResponse.matchStatus({
        200: (ok) => ok.json,
        429: () => {
          const retryAfter = retryAfterMillis(response);
          return Effect.fail(
            new SlackRateLimited({
              message: `${endpoint.method}: ratelimited`,
              method: endpoint.method,
              code: "ratelimited",
              ...(requestId === undefined ? {} : { requestId }),
              ...(retryAfter === undefined ? {} : { retryAfterMillis: retryAfter }),
            }),
          );
        },
        orElse: (other) =>
          Effect.fail(
            new SlackUnexpectedStatus({
              message: `${endpoint.method}: HTTP ${other.status}`,
              method: endpoint.method,
              status: other.status,
            }),
          ),
      }),
    );

    const refusal = decodeRefusal(body);
    if (Option.isSome(refusal)) {
      return yield* fromRefusal({
        method: endpoint.method,
        code: refusal.value.error,
        requestId,
        needed: refusal.value.needed,
        retryAfterMillis: retryAfterMillis(response),
      });
    }
    return yield* endpoint.decodeSuccess(withoutNulls(body));
  },
  (effect, endpoint) => observe(effect, endpoint.method),
);
