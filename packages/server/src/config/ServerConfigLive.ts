import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { loadConfig } from "./load.ts";
import { ServerConfig } from "./ServerConfig.ts";

/** `SLACK_MCP_CONFIG` names the YAML file; everything else lives in it. */
export const configPath = Config.String("SLACK_MCP_CONFIG").pipe(Config.withDefault("config.yaml"));

export const makeServerConfig = Effect.fn("makeServerConfig")(function* () {
  return ServerConfig.of(yield* loadConfig(yield* configPath));
});

export const ServerConfigLive = Layer.effect(ServerConfig, makeServerConfig());
