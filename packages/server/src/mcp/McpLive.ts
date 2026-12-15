import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpServer from "effect/ai/McpServer";
import * as Layer from "effect/Layer";

import { PrincipalMiddleware } from "../http/PrincipalMiddleware.ts";
import { SubscriptionsLive } from "../subscriptions/SubscriptionsLive.ts";
import { SubscriptionResource } from "./SubscriptionResource.ts";
import { SlackTools } from "./tools.ts";
import { ToolsLive } from "./ToolsLive.ts";

const Registrations = Layer.mergeAll(
  McpServer.toolkit(SlackTools).pipe(Layer.provide(ToolsLive)),
  SubscriptionResource,
).pipe(Layer.provide(SubscriptionsLive));

/**
 * Streamable HTTP at `/mcp`. Pushes reach clients through `2026-07-28` `subscriptions/listen`;
 * Effect's HTTP transport has no GET SSE stream, so earlier revisions read the resource instead.
 */
export const McpLive = McpServer.layerHttp({
  name: "slack-mcp",
  version: "0.0.0",
  description: "Slack: messages with full mrkdwn and Block Kit, and live subscriptions to threads.",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
  allowSessionTermination: true,
  registrations: Registrations,
}).pipe(Layer.provide(PrincipalMiddleware.layer));
