/** Turns failures into `ToolFailure`s the model can read; nothing secret or internal crosses over. */
import type { SlackOpError } from "@distilled.cloud/slack/Protocol";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** A tool call that failed in a way the model can act on; never carries tokens or payloads. */
export class ToolFailure extends Schema.TaggedError<ToolFailure, { readonly brand: unique symbol }>()("ToolFailure", {
  message: Schema.String,
  /** Slack's error code (`channel_not_found`, `missing_scope`, …) or this server's reason. */
  code: Schema.String,
}) {}

/**
 * Fails with `failure`, what the model may read, after logging the error behind it: tool results
 * carry no causes, the log does.
 */
export const failWithLog =
  (failure: ToolFailure) =>
  (error: Cause.YieldableError): Effect.Effect<never, ToolFailure> =>
    Effect.logWarning(failure.message, Cause.fail(error)).pipe(
      Effect.annotateLogs({ code: failure.code }),
      Effect.andThen(Effect.fail(failure)),
    );

export type SlackCallError = SlackOpError | Schema.SchemaError;

const statusFailure = (code: string) => (error: { readonly message: string }) =>
  Effect.fail(new ToolFailure({ message: error.message, code }));

/** `call.pipe(slackFailures)`: Slack's refusals keep their code; transport problems become generic. */
export const slackFailures = <A, R>(effect: Effect.Effect<A, SlackCallError, R>): Effect.Effect<A, ToolFailure, R> =>
  effect.pipe(
    Effect.catchTags({
      SlackError: (error) => {
        const detail =
          error.needed !== undefined ? `${error.code} (needed: ${error.needed})` : error.message || error.code;
        return Effect.fail(new ToolFailure({ message: detail, code: error.code }));
      },
      SlackRateLimited: (error) =>
        Effect.fail(
          new ToolFailure({
            message:
              error.retryAfter === undefined
                ? "Slack rate-limited this call; retry later"
                : `Slack rate-limited this call; retry in ${Math.ceil(Duration.toMillis(error.retryAfter) / 1000)} s`,
            code: error.code,
          }),
        ),
      TooManyRequests: (error) =>
        Effect.fail(
          new ToolFailure({
            message:
              error.retryAfter === undefined
                ? "Slack rate-limited this call; retry later"
                : `Slack rate-limited this call; retry in ${Math.ceil(Duration.toMillis(error.retryAfter) / 1000)} s`,
            code: "rate_limited",
          }),
        ),
      Unauthorized: (error) => Effect.fail(new ToolFailure({ message: error.message, code: error.message })),
      Forbidden: statusFailure("forbidden"),
      NotFound: statusFailure("not_found"),
      BadRequest: statusFailure("invalid_arguments"),
      Conflict: statusFailure("conflict"),
      Locked: statusFailure("locked"),
      UnprocessableEntity: statusFailure("invalid_arguments"),
      InternalServerError: statusFailure("internal_error"),
      BadGateway: statusFailure("http_502"),
      ServiceUnavailable: statusFailure("service_unavailable"),
      GatewayTimeout: statusFailure("request_timeout"),
      SlackHttpError: (error) => Effect.fail(new ToolFailure({ message: error.message, code: `http_${error.status}` })),
      HttpClientError: failWithLog(new ToolFailure({ message: "Slack is unreachable", code: "unreachable" })),
      SlackParseError: failWithLog(
        new ToolFailure({ message: "Slack answered in an unexpected shape", code: "unexpected_response" }),
      ),
      SchemaError: failWithLog(
        new ToolFailure({ message: "Slack answered in an unexpected shape", code: "unexpected_response" }),
      ),
      InvalidInput: failWithLog(new ToolFailure({ message: "Invalid request parameters", code: "invalid_arguments" })),
      SdkError: failWithLog(new ToolFailure({ message: "Slack call failed unexpectedly", code: "internal" })),
    }),
  );

interface ServerSideError {
  readonly _tag: "StorageError" | "EncryptionUnavailable";
  readonly message: string;
}

const isServerSide = (error: { readonly _tag: string }): error is ServerSideError =>
  error._tag === "StorageError" || error._tag === "EncryptionUnavailable";

/** Storage and encryption failures reach the model as one generic failure; the log has the tag. */
export const serverFailures = <A, R>(effect: Effect.Effect<A, ToolFailure | ServerSideError, R>) =>
  effect.pipe(
    Effect.catchIf(isServerSide, (error) =>
      Effect.logError("tool failed on the server", Cause.fail(error)).pipe(
        Effect.annotateLogs({ error: error._tag }),
        Effect.andThen(
          Effect.fail(new ToolFailure({ message: "the server could not complete this", code: "internal" })),
        ),
      ),
    ),
  );

export const notFound = (error: { readonly message: string }) =>
  Effect.fail(new ToolFailure({ message: error.message, code: "not_found" }));

export const invalid = (message: string) => Effect.fail(new ToolFailure({ message, code: "invalid_arguments" }));
