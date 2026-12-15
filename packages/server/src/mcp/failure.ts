/** Turns client-level failures into `ToolFailure`s the model can read. */
import * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as Schema from "effect/Schema";
import type { SlackApiError } from "@slack-mcp/slack/error";

import { ToolFailure } from "./tools.ts";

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
      SlackRateLimited: fromSlack,
      SlackServerError: fromSlack,
      SlackRefused: fromSlack,
      SlackUnexpectedStatus: fromSlack,
      HttpClientError: () => Effect.fail(new ToolFailure({ message: "Slack is unreachable", code: "unreachable" })),
      SchemaError: () =>
        Effect.fail(new ToolFailure({ message: "Slack answered in an unexpected shape", code: "unexpected_response" })),
    }),
  );
