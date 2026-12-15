import * as McpServer from "effect/ai/McpServer";
import * as Effect from "effect/Effect";

import { ClientPreferences } from "./ClientPreferences.ts";
import { offers } from "./preferences.ts";

/** Hides the tools the client's preferences leave out, from `tools/list` and from calls. */
export const ToolVisibility = McpServer.visibility(
  Effect.fn("ToolVisibility")(function* (options: McpServer.MiddlewareOptions) {
    return !options.method.startsWith("tools/") || offers(yield* ClientPreferences, options.target);
  }),
);
