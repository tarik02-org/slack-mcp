import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpServer from "effect/ai/McpServer";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ConfigInvalid } from "../config/error.ts";
import { featuresOf } from "../config/schema.ts";
import { ServerConfig } from "../config/ServerConfig.ts";
import { ClientPreferencesMiddleware } from "../http/ClientPreferencesMiddleware.ts";
import { PrincipalMiddleware } from "../http/PrincipalMiddleware.ts";
import { Subscriptions } from "../subscriptions/Subscriptions.ts";
import { SubscriptionEvent, SubscriptionResource } from "./SubscriptionEvents.ts";
import { ToolTelemetry } from "./ToolTelemetry.ts";
import { toolVisibility } from "./ToolVisibility.ts";
import { catalog, toolsets } from "./catalog.ts";
import { CanvasTools, CanvasToolsLive } from "./tools/canvases.ts";
import { ConversationTools, ConversationToolsLive } from "./tools/conversations.ts";
import { FileTools, FileToolsLive } from "./tools/files.ts";
import { ListTools, ListToolsLive } from "./tools/lists.ts";
import { MessagingTools, MessagingToolsLive } from "./tools/messaging.ts";
import { ReadingTools, ReadingToolsLive } from "./tools/reading.ts";
import { SearchTools, SearchToolsLive } from "./tools/search.ts";
import { SubscriptionTools, SubscriptionToolsLive } from "./tools/subscriptions.ts";
import { WebhookTools, WebhookToolsLive } from "./tools/webhooks.ts";

const CoreTools = Layer.mergeAll(
  McpServer.toolkit(MessagingTools).pipe(Layer.provide(MessagingToolsLive)),
  McpServer.toolkit(ReadingTools).pipe(Layer.provide(ReadingToolsLive)),
  McpServer.toolkit(SearchTools).pipe(Layer.provide(SearchToolsLive)),
  McpServer.toolkit(CanvasTools).pipe(Layer.provide(CanvasToolsLive)),
  McpServer.toolkit(FileTools).pipe(Layer.provide(FileToolsLive)),
  McpServer.toolkit(ListTools).pipe(Layer.provide(ListToolsLive)),
  McpServer.toolkit(ConversationTools).pipe(Layer.provide(ConversationToolsLive)),
);

const SubscriptionToolkit = McpServer.toolkit(SubscriptionTools).pipe(Layer.provide(SubscriptionToolsLive));

const WebhookToolkit = McpServer.toolkit(WebhookTools).pipe(Layer.provide(WebhookToolsLive));

/** Forwards subscription changes as `notifications/resources/updated` to connected clients. */
const SubscriptionNotifications = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const subscriptions = yield* Subscriptions;
    yield* subscriptions.updated.pipe(
      Stream.runForEach((uri) => server.notifications["notifications/resources/updated"]({ uri })),
      Effect.forkScoped,
    );
  }),
);

/**
 * Every tool, resource and event the configuration's `features` leave on, behind client preferences
 * and `features.deniedTools`. `transport.webhooks: false` drops the webhook tools where no HTTP
 * server can hand out their secrets (stdio).
 */
export const registrations = (transport: { readonly webhooks: boolean }) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const features = featuresOf(yield* ServerConfig);
      const unknown = features.deniedTools.filter((name) => !catalog.has(name) && !(name in toolsets));
      if (unknown.length > 0) {
        return yield* new ConfigInvalid({
          message: `features.deniedTools: unknown ${unknown.join(", ")}`,
          path: "features",
        });
      }
      const tools = Layer.mergeAll(
        CoreTools,
        features.subscriptions ? SubscriptionToolkit : Layer.empty,
        features.webhooks && transport.webhooks ? WebhookToolkit : Layer.empty,
      ).pipe(Layer.provide(toolVisibility(new Set(features.deniedTools)).combine(ToolTelemetry).layer));
      return features.subscriptions
        ? Layer.mergeAll(tools, SubscriptionResource, SubscriptionEvent, SubscriptionNotifications)
        : tools;
    }),
  );

export const serverInfo = {
  name: "slack-mcp",
  version: "0.0.0",
  description: "Slack with full mrkdwn and Block Kit, search, canvases, files, subscriptions, and webhooks.",
};

/**
 * Streamable HTTP at `/mcp`. Pushes: `2026-07-28` `subscriptions/listen` and the Events extension;
 * earlier revisions `resources/subscribe` plus the GET SSE stream (patched into Effect). With
 * `server.stateless`, every POST runs its own request-scoped server instead: `2026-07-28` only, no
 * sessions or pushes (subscriptions are polled with `events/poll` or delivered to webhooks).
 */
const requestMiddleware = Layer.merge(PrincipalMiddleware.layer, ClientPreferencesMiddleware.layer);

/** Request-scoped MCP (`2026-07-28` only): for `server.stateless` and serverless hosts. */
export const McpStatelessLive = McpServer.layerHttpRequestScoped({
  ...serverInfo,
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: registrations({ webhooks: true }),
}).pipe(Layer.provide(requestMiddleware));

const McpSessionsLive = McpServer.layerHttp({
  ...serverInfo,
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
  allowSessionTermination: true,
  registrations: registrations({ webhooks: true }),
}).pipe(Layer.provide(requestMiddleware));

export const McpLive = Layer.unwrap(
  Effect.map(Effect.service(ServerConfig), (config) =>
    config.server.stateless === true ? McpStatelessLive : McpSessionsLive,
  ),
);
