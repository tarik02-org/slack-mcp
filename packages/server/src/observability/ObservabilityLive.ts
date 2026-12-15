/**
 * Logging, tracing and metrics from `observability` in the configuration: the log format and level,
 * OTLP export of spans (every `Effect.fn`), logs and metrics, and a Prometheus scrape endpoint.
 */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Otlp from "effect/observability/Otlp";
import * as PrometheusMetrics from "effect/observability/PrometheusMetrics";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";

import { ServerConfig } from "../config/ServerConfig.ts";

const loggers = {
  pretty: Logger.consolePretty(),
  json: Logger.consoleJson,
  logfmt: Logger.consoleLogFmt,
};

export const ObservabilityLive = Layer.unwrap(
  Effect.gen(function* () {
    const config = (yield* ServerConfig).observability ?? {};
    const otlp = config.otlp;
    return Layer.mergeAll(
      Logger.layer([loggers[config.logFormat ?? "pretty"]]),
      Layer.succeed(References.MinimumLogLevel, config.logLevel ?? "Info"),
      otlp === undefined
        ? Layer.empty
        : Otlp.layerJson({
            baseUrl: otlp.endpoint,
            resource: { serviceName: otlp.serviceName ?? "slack-mcp" },
            headers: Object.fromEntries(
              Object.entries(otlp.headers ?? {}).map(([name, value]) => [name, Redacted.value(value)]),
            ),
            // Keep the console logger too; OTLP gets a copy.
            loggerMergeWithExisting: true,
          }),
    );
  }),
);

const isPath = (path: string): path is `/${string}` => path.startsWith("/");

/** `GET <path>`: the metrics in Prometheus text format; with a token, only for `Bearer <token>`. */
export const PrometheusRoutesLive = Layer.unwrap(
  Effect.gen(function* () {
    const prometheus = (yield* ServerConfig).observability?.prometheus;
    if (prometheus === undefined) {
      return Layer.empty;
    }
    const expected = prometheus.token === undefined ? undefined : `Bearer ${Redacted.value(prometheus.token)}`;
    return HttpRouter.add(
      "GET",
      prometheus.path !== undefined && isPath(prometheus.path) ? prometheus.path : "/metrics",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (expected !== undefined && request.headers["authorization"] !== expected) {
          return HttpServerResponse.empty({ status: 401 });
        }
        return HttpServerResponse.text(yield* PrometheusMetrics.format(), {
          contentType: "text/plain; version=0.0.4; charset=utf-8",
        });
      }),
    );
  }),
);
