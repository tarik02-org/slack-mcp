import * as Context from "effect/Context";

import type { AppConfig } from "./schema.ts";

/** The loaded, resolved configuration file. */
export class ServerConfig extends Context.Service<ServerConfig, AppConfig>()("@slack-mcp/server/ServerConfig") {}
