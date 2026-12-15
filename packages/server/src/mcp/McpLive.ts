import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpServer from "effect/ai/McpServer";
import * as Layer from "effect/Layer";

import { ClientPreferencesMiddleware } from "../http/ClientPreferencesMiddleware.ts";
import { PrincipalMiddleware } from "../http/PrincipalMiddleware.ts";
import { SubscriptionsLive } from "../subscriptions/SubscriptionsLive.ts";
import { SubscriptionEvent, SubscriptionResource } from "./SubscriptionEvents.ts";
import { ToolTelemetry } from "./ToolTelemetry.ts";
import { ToolVisibility } from "./ToolVisibility.ts";
import { CanvasTools, CanvasToolsLive } from "./tools/canvases.ts";
import { ConversationTools, ConversationToolsLive } from "./tools/conversations.ts";
import { FileTools, FileToolsLive } from "./tools/files.ts";
import { ListTools, ListToolsLive } from "./tools/lists.ts";
import { MessagingTools, MessagingToolsLive } from "./tools/messaging.ts";
import { ReadingTools, ReadingToolsLive } from "./tools/reading.ts";
import { SearchTools, SearchToolsLive } from "./tools/search.ts";
import { SubscriptionTools, SubscriptionToolsLive } from "./tools/subscriptions.ts";
import { WebhookTools, WebhookToolsLive } from "./tools/webhooks.ts";

const Tools = Layer.mergeAll(
  McpServer.toolkit(MessagingTools).pipe(Layer.provide(MessagingToolsLive)),
  McpServer.toolkit(ReadingTools).pipe(Layer.provide(ReadingToolsLive)),
  McpServer.toolkit(SearchTools).pipe(Layer.provide(SearchToolsLive)),
  McpServer.toolkit(CanvasTools).pipe(Layer.provide(CanvasToolsLive)),
  McpServer.toolkit(FileTools).pipe(Layer.provide(FileToolsLive)),
  McpServer.toolkit(ListTools).pipe(Layer.provide(ListToolsLive)),
  McpServer.toolkit(ConversationTools).pipe(Layer.provide(ConversationToolsLive)),
  McpServer.toolkit(SubscriptionTools).pipe(Layer.provide(SubscriptionToolsLive)),
  McpServer.toolkit(WebhookTools).pipe(Layer.provide(WebhookToolsLive)),
).pipe(Layer.provide(ToolVisibility.combine(ToolTelemetry).layer));

const Registrations = Layer.mergeAll(Tools, SubscriptionResource, SubscriptionEvent).pipe(
  Layer.provide(SubscriptionsLive),
);

/**
 * Streamable HTTP at `/mcp`. Pushes: `2026-07-28` `subscriptions/listen` and the Events extension;
 * earlier revisions `resources/subscribe` plus the GET SSE stream (patched into Effect).
 */
export const McpLive = McpServer.layerHttp({
  name: "slack-mcp",
  version: "0.0.0",
  description: "Slack with full mrkdwn and Block Kit, search, canvases, files, subscriptions, and webhooks.",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
  allowSessionTermination: true,
  registrations: Registrations,
}).pipe(Layer.provide(PrincipalMiddleware.layer), Layer.provide(ClientPreferencesMiddleware.layer));
