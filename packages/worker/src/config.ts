import { parseConfig } from "@slack-mcp/core/config/load";
import { ServerConfig } from "@slack-mcp/core/config/ServerConfig";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

/**
 * The configuration from its YAML text; `!env NAME` reads the current `ConfigProvider` (the host's
 * variables and secrets). Hosts have no files, so `!file` fails.
 */
export const ServerConfigFromText = (text: string) =>
  Layer.effect(
    ServerConfig,
    Effect.map(parseConfig(text, "SLACK_MCP_CONFIG"), (config) => ServerConfig.of(config)),
  ).pipe(Layer.provide(FileSystem.layerNoop({})));

/** The variables a configuration reads with `!env` / `!env?`, so a host can bind exactly those. */
export const referencedVariables = (text: string) =>
  [...text.matchAll(/!env(\?)?\s+([A-Za-z_][A-Za-z0-9_]*)/g)].map((match) => ({
    name: match[2] ?? "",
    optional: match[1] === "?",
  }));
