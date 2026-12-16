/** Shared Slack client wiring: credentials, telemetry (`slack_api_calls_*`), and default retry policy. */
import * as SlackCredentials from "@distilled.cloud/slack/Credentials";
import * as SlackRetry from "@distilled.cloud/slack/Retry";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export const apiCalls = Metric.counter("slack_api_calls_total", {
  description: "Slack Web API calls, by method and outcome.",
});

export const apiDuration = Metric.histogram("slack_api_call_duration_seconds", {
  description: "Slack Web API call latency, by method.",
  boundaries: Metric.exponentialBoundaries({ start: 0.01, factor: 2, count: 12 }),
});

const EnvelopeOutcome = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  error: Schema.optionalKey(Schema.String),
});
const decodeOutcome = Schema.decodeUnknownOption(Schema.fromJsonString(EnvelopeOutcome));

const methodOf = (url: string) => URL.parse(url)?.pathname.split("/").at(-1) ?? "unknown";

const record = (method: string, outcome: string, start: number) =>
  Effect.flatMap(Clock.currentTimeMillis, (end) =>
    Effect.all(
      [
        Metric.update(Metric.withAttributes(apiCalls, { method, outcome }), 1),
        Metric.update(Metric.withAttributes(apiDuration, { method }), (end - start) / 1000),
        Effect.logTrace("Slack API call").pipe(Effect.annotateLogs({ method, outcome, durationMs: end - start })),
      ],
      { discard: true },
    ),
  );

/** Observes every Slack Web API HTTP request with Prometheus metrics and a trace log. */
export const withSlackTelemetry = (http: HttpClient.HttpClient): HttpClient.HttpClient =>
  HttpClient.transform(http, (effect, request) => {
    const method = methodOf(request.url);
    return Effect.flatMap(Clock.currentTimeMillis, (start) =>
      effect.pipe(
        Effect.tap((response) =>
          Effect.gen(function* () {
            let outcome: string;
            if (response.status === 429) {
              outcome = "rate_limited";
            } else if (response.status >= 400) {
              outcome = `http_${response.status}`;
            } else {
              // `response.text` is memoized on `HttpClientResponse`, so the protocol reads the same bytes.
              const body = yield* response.text.pipe(Effect.option);
              const parsed = Option.flatMap(body, decodeOutcome);
              outcome = Option.isSome(parsed) && parsed.value.ok === false ? (parsed.value.error ?? "error") : "ok";
            }
            yield* record(method, outcome, start);
          }),
        ),
        Effect.tapError((error) => record(method, error.reason._tag, start)),
      ),
    );
  });

/** Empty token for credential-less OAuth exchange endpoints (`oauth.v2.access`). */
export const emptyToken = Redacted.make("");

/** Normalizes a token that may arrive either plain or already wrapped in `Redacted`. */
export const asRedacted = (value: string | Redacted.Redacted): Redacted.Redacted =>
  Redacted.isRedacted(value) ? value : Redacted.make(value);

/** Provides `@distilled.cloud/slack` credentials, telemetry-wrapped `HttpClient`, and disables hidden retries unless overridden. */
export const provideSlack =
  (options: {
    readonly token: Redacted.Redacted;
    readonly apiUrl: string;
    readonly http: HttpClient.HttpClient;
    readonly retry?: SlackRetry.Options;
  }) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      options.retry === undefined ? SlackRetry.none : SlackRetry.policy(options.retry),
      Effect.provide(SlackCredentials.credentials({ token: options.token, apiBaseUrl: options.apiUrl })),
      Effect.provideService(HttpClient.HttpClient, withSlackTelemetry(options.http)),
    );
