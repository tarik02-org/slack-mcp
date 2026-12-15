import * as McpServer from "effect/ai/McpServer";
import * as Effect from "effect/Effect";

import { catalog } from "./catalog.ts";
import { ClientPreferences } from "./ClientPreferences.ts";
import { offers } from "./preferences.ts";

/**
 * Hides tools from `tools/list` and from calls: those `denied` by the deployment (tool or toolset
 * names), then those the client's preferences leave out.
 */
export const toolVisibility = (denied: ReadonlySet<string>) =>
  McpServer.visibility(
    Effect.fn("ToolVisibility")(function* (options: McpServer.MiddlewareOptions) {
      if (!options.method.startsWith("tools/")) {
        return true;
      }
      const toolset = catalog.get(options.target)?.toolset;
      if (denied.has(options.target) || (toolset !== undefined && denied.has(toolset))) {
        return false;
      }
      return offers(yield* ClientPreferences, options.target);
    }),
  );
