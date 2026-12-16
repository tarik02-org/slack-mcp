import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { loadConfig, parseConfig } from "./load.ts";
import { ServerConfig } from "./ServerConfig.ts";

/** `SLACK_MCP_CONFIG` names the YAML file; everything else lives in it. */
export const configPath = Config.String("SLACK_MCP_CONFIG").pipe(Config.withDefault("config.yaml"));

export const makeServerConfig = Effect.fn("makeServerConfig")(function* () {
  return ServerConfig.of(yield* loadConfig(yield* configPath));
});

export const ServerConfigLive = Layer.effect(ServerConfig, makeServerConfig());

/** What stdio runs with when no file is given: passthrough only, state in memory. */
const stdioDefaults = `server: { publicUrl: "http://localhost", database: ":memory:" }`;

/** Stdio reads `SLACK_MCP_CONFIG` when set, else runs on `stdioDefaults`. */
export const makeStdioServerConfig = Effect.fn("makeStdioServerConfig")(function* () {
  const path = yield* Config.option(Config.String("SLACK_MCP_CONFIG"));
  return ServerConfig.of(
    Option.isSome(path) ? yield* loadConfig(path.value) : yield* parseConfig(stdioDefaults, "stdio defaults"),
  );
});

export const StdioServerConfigLive = Layer.effect(ServerConfig, makeStdioServerConfig());
