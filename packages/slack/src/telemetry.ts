/** Metrics and trace logs of Web API calls: per method, by outcome (`ok`, Slack's error code, or the failure). */
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Metric from "effect/Metric";

export const apiCalls = Metric.counter("slack_api_calls_total", {
  description: "Slack Web API calls, by method and outcome.",
});
export const apiDuration = Metric.histogram("slack_api_call_duration_seconds", {
  description: "Slack Web API call latency, by method.",
  boundaries: Metric.exponentialBoundaries({ start: 0.01, factor: 2, count: 12 }),
});

const outcomeOf = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) {
    return "ok";
  }
  const failure = exit.cause.reasons.find(Cause.isFailReason)?.error;
  if (typeof failure === "object" && failure !== null && "code" in failure && typeof failure.code === "string") {
    return failure.code;
  }
  if (typeof failure === "object" && failure !== null && "_tag" in failure && typeof failure._tag === "string") {
    return failure._tag;
  }
  return Cause.hasInterrupts(exit.cause) ? "interrupted" : "defect";
};

/** Records `effect` as one call of `method`. */
export const observe = <A, E, R>(effect: Effect.Effect<A, E, R>, method: string) =>
  Effect.flatMap(Clock.currentTimeMillis, (start) =>
    Effect.onExit(effect, (exit) =>
      Effect.flatMap(Clock.currentTimeMillis, (end) => {
        const outcome = outcomeOf(exit);
        return Effect.all([
          Metric.update(Metric.withAttributes(apiCalls, { method, outcome }), 1),
          Metric.update(Metric.withAttributes(apiDuration, { method }), (end - start) / 1000),
          Effect.logTrace("Slack API call").pipe(Effect.annotateLogs({ method, outcome, durationMs: end - start })),
        ]);
      }),
    ),
  );
