/**
 * MCP over stdio for one user: `slack-mcp stdio`. Tokens come from `SLACK_USER_TOKEN` (and
 * `SLACK_APP_TOKEN` for subscriptions over Socket Mode), preferences from `SLACK_MCP_TOOLS`,
 * `SLACK_MCP_TOOLSETS`, `SLACK_MCP_READ_ONLY` and `SLACK_MCP_ATTRIBUTION`. stdout carries the
 * protocol, so every log goes to stderr.
 */
import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpServer from "effect/ai/McpServer";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { admitted } from "@slack-mcp/core/auth/access";
import { PassthroughAuth } from "@slack-mcp/core/auth/PassthroughAuth";
import { ServerConfig } from "@slack-mcp/core/config/ServerConfig";
import { CurrentPrincipal } from "@slack-mcp/core/auth/principal";
import { ClientPreferences } from "@slack-mcp/core/mcp/ClientPreferences";
import { registrations, serverInfo } from "@slack-mcp/core/mcp/McpLive";
import { parsePreferences } from "@slack-mcp/core/mcp/preferences";

class AccessDenied extends Schema.TaggedError<AccessDenied, { readonly brand: unique symbol }>()("AccessDenied", {
  message: Schema.String,
}) {}

const preferenceNames = ["tools", "toolsets", "read_only", "attribution"];

/** The one principal and the preferences of this process, for every request. */
const StdioContext = McpServer.middleware<{ provides: CurrentPrincipal | ClientPreferences }>()(
  Effect.gen(function* () {
    const passthrough = yield* PassthroughAuth;
    const appToken = yield* Config.option(Config.Redacted("SLACK_APP_TOKEN"));
    const principal = yield* passthrough.authenticate({
      userToken: yield* Config.Redacted("SLACK_USER_TOKEN"),
      appToken: Option.getOrUndefined(appToken),
    });
    if (!admitted((yield* ServerConfig).access, principal.identity)) {
      return yield* new AccessDenied({ message: "this server is not open to the Slack account of SLACK_USER_TOKEN" });
    }
    const settings = new Map<string, string>();
    for (const name of preferenceNames) {
      const value = yield* Config.option(Config.String(`SLACK_MCP_${name.toUpperCase()}`));
      if (Option.isSome(value)) {
        settings.set(name, value.value);
      }
    }
    const preferences = yield* Effect.fromResult(parsePreferences((name) => settings.get(name)));
    yield* Effect.logInfo("stdio session ready").pipe(
      Effect.annotateLogs({ team: principal.identity.teamId, user: principal.identity.userId }),
    );
    return (effect) =>
      effect.pipe(
        Effect.provideService(CurrentPrincipal, principal),
        Effect.provideService(ClientPreferences, preferences),
      );
  }),
);

export const StdioLive = McpServer.layerStdio({
  ...serverInfo,
  protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
  registrations: registrations({ webhooks: false }),
}).pipe(Layer.provide(StdioContext.layer));
