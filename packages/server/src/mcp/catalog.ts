/** Every tool by name, with its toolset and whether it only reads; what client preferences filter on. */
import * as Tool from "effect/ai/Tool";
import * as Context from "effect/Context";

import { CanvasTools } from "./tools/canvases.ts";
import { ConversationTools } from "./tools/conversations.ts";
import { FileTools } from "./tools/files.ts";
import { ListTools } from "./tools/lists.ts";
import { MessagingTools } from "./tools/messaging.ts";
import { ReadingTools } from "./tools/reading.ts";
import { SearchTools } from "./tools/search.ts";
import { SubscriptionTools } from "./tools/subscriptions.ts";
import { WebhookTools } from "./tools/webhooks.ts";

export const toolsets = {
  messaging: MessagingTools,
  reading: ReadingTools,
  search: SearchTools,
  canvases: CanvasTools,
  files: FileTools,
  lists: ListTools,
  conversations: ConversationTools,
  subscriptions: SubscriptionTools,
  webhooks: WebhookTools,
};

export interface CatalogEntry {
  readonly toolset: string;
  readonly readOnly: boolean;
}

export const catalog: ReadonlyMap<string, CatalogEntry> = new Map(
  Object.entries(toolsets).flatMap(([toolset, toolkit]) =>
    Object.values<Tool.Any>(toolkit.tools).map(
      (tool) => [tool.name, { toolset, readOnly: Context.get(tool.annotations, Tool.Readonly) }] as const,
    ),
  ),
);
