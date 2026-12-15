import { parseConfig } from "@slack-mcp/core/config/load";
import { ServerConfig } from "@slack-mcp/core/config/ServerConfig";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import type { Env } from "./env.ts";
import { stringBindings } from "./env.ts";

/** `SLACK_MCP_CONFIG` holds the YAML; `!env NAME` reads the Worker's variables and secrets; `!file` cannot work here. */
export const ServerConfigWorker = (env: Env) =>
  Layer.effect(
    ServerConfig,
    Effect.map(parseConfig(env.SLACK_MCP_CONFIG, "SLACK_MCP_CONFIG"), (config) => ServerConfig.of(config)),
  ).pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(stringBindings(env)))),
    Layer.provide(FileSystem.layerNoop({})),
  );
