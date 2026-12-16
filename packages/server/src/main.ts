/**
 * `slack-mcp`: the HTTP server (passthrough and hosted, Slack events, webhooks); `slack-mcp stdio`:
 * one user's MCP over stdin/stdout (`stdio.ts`).
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Command from "effect/cli/Command";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Socket from "effect/socket/Socket";
import { createServer } from "node:http";

import { BackgroundForked, BackgroundLoops } from "./BackgroundLive.ts";
import { ServerConfig } from "@slack-mcp/core/config/ServerConfig";
import { ServerConfigLive, StdioServerConfigLive } from "@slack-mcp/core/config/ServerConfigLive";
import { AddressLimitMiddleware } from "@slack-mcp/core/http/AddressLimitMiddleware";
import { HostedRoutesLive } from "@slack-mcp/core/http/hosted-routes";
import { RoutesLive } from "@slack-mcp/core/http/routes";
import { McpLive } from "@slack-mcp/core/mcp/McpLive";
import {
  ObservabilityLive,
  ObservabilityStdio,
  PrometheusRoutesLive,
} from "@slack-mcp/core/observability/ObservabilityLive";
import { NodeServicesLive } from "./runtime.ts";
import { StdioLive } from "./stdio.ts";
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
  Layer.mergeAll(
    McpLive,
    RoutesLive,
    HostedRoutesLive,
    PrometheusRoutesLive,
    AddressLimitMiddleware,
    StartupLog,
    BackgroundLoops,
  ),
).pipe(
  Layer.provide(HttpServerLive),
  Layer.provide(BackgroundForked),
  Layer.provide(NodeServicesLive),
  Layer.provide(ObservabilityLive),
  Layer.provideMerge(ServerConfigLive),
  Layer.provide(PlatformLive),
);

const StdioServerLive = Layer.mergeAll(StdioLive, StartupLog, BackgroundLoops).pipe(
  Layer.provide(NodeServicesLive),
  Layer.provide(ObservabilityStdio),
  Layer.provideMerge(StdioServerConfigLive),
  Layer.provide(PlatformLive),
);

const stdio = Command.make("stdio", {}, () =>
  Layer.launch(StdioServerLive).pipe(Effect.provideService(Logger.LogToStderr, true)),
).pipe(
  Command.withDescription("Serve one user's MCP over stdin/stdout (tokens from SLACK_USER_TOKEN, SLACK_APP_TOKEN)."),
);

const server = Command.make("slack-mcp", {}, () => Layer.launch(ServerLive)).pipe(
  Command.withDescription("Serve MCP over HTTP (SLACK_MCP_CONFIG names the configuration file)."),
  Command.withSubcommands([stdio]),
);

Command.run(server, { version: "0.0.0" }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
