/** Turns failures into `ToolFailure`s the model can read; nothing secret or internal crosses over. */
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as Schema from "effect/Schema";
import type { SlackApiError } from "@slack-mcp/slack/error";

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

export type SlackCallError = SlackApiError | HttpClientError.HttpClientError | Schema.SchemaError;

const fromSlack = (error: SlackApiError) =>
  Effect.fail(
    new ToolFailure({
      message: error.message,
      code: error._tag === "SlackUnexpectedStatus" ? `http_${error.status}` : error.code,
    }),
  );

/** `call.pipe(slackFailures)`: Slack's refusals keep their code; transport problems become generic. */
export const slackFailures = <A, R>(effect: Effect.Effect<A, SlackCallError, R>): Effect.Effect<A, ToolFailure, R> =>
  effect.pipe(
    Effect.catchTags({
      SlackUnauthorized: fromSlack,
      SlackForbidden: fromSlack,
      SlackNotFound: fromSlack,
      SlackInvalidRequest: fromSlack,
      SlackRateLimited: (error) =>
        Effect.fail(
          new ToolFailure({
            message:
              error.retryAfterMillis === undefined
                ? "Slack rate-limited this call; retry later"
                : `Slack rate-limited this call; retry in ${Math.ceil(error.retryAfterMillis / 1000)} s`,
            code: error.code,
          }),
        ),
      SlackServerError: fromSlack,
      SlackRefused: fromSlack,
      SlackUnexpectedStatus: fromSlack,
      HttpClientError: failWithLog(new ToolFailure({ message: "Slack is unreachable", code: "unreachable" })),
      SchemaError: failWithLog(
        new ToolFailure({ message: "Slack answered in an unexpected shape", code: "unexpected_response" }),
      ),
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
