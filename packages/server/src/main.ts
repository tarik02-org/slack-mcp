import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";
import { createServer } from "node:http";

import { ServerConfig } from "./config/ServerConfig.ts";
import { ServerConfigLive } from "./config/ServerConfigLive.ts";
import { HostedRoutesLive } from "./http/hosted-routes.ts";
import { RoutesLive } from "./http/routes.ts";
import { McpLive } from "./mcp/McpLive.ts";
import { ObservabilityLive, PrometheusRoutesLive } from "./observability/ObservabilityLive.ts";
import { ServicesLive } from "./runtime.ts";

const PlatformLive = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  FetchHttpClient.layer,
  Socket.layerWebSocketConstructorGlobal,
);

const HttpServerLive = Layer.unwrap(
  Effect.map(ServerConfig, (config) =>
    NodeHttpServer.layer(createServer, { port: config.server.port, host: config.server.host }),
  ),
);

/** What this instance serves, once at start: modes, apps and their event transports, telemetry. */
const StartupLog = Layer.effectDiscard(
  Effect.flatMap(Effect.service(ServerConfig), (config) =>
    Effect.logInfo("slack-mcp starting").pipe(
      Effect.annotateLogs({
        publicUrl: config.server.publicUrl,
        passthrough: config.passthrough.enabled,
        hosted: config.server.authSecret !== undefined,
        apps: config.apps.map((app) => `${app.id}:${app.events._tag}`).join(",") || "-",
        otlp: config.observability?.otlp !== undefined,
        prometheus: config.observability?.prometheus !== undefined,
      }),
    ),
  ),
);

const ServerLive = HttpRouter.serve(
  Layer.mergeAll(McpLive, RoutesLive, HostedRoutesLive, PrometheusRoutesLive, StartupLog),
).pipe(
  Layer.provide(HttpServerLive),
  Layer.provide(ServicesLive),
  Layer.provide(ObservabilityLive),
  Layer.provideMerge(ServerConfigLive),
  Layer.provide(PlatformLive),
);

NodeRuntime.runMain(Layer.launch(ServerLive));
