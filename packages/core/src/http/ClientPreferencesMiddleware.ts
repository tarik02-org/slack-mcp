/** Reads the client's preferences from the MCP endpoint's query, else `X-Slack-MCP-<Name>` headers. */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Result from "effect/Result";

import { ClientPreferences } from "../mcp/ClientPreferences.ts";
import { parsePreferences } from "../mcp/preferences.ts";

const preferencesOf = (request: HttpServerRequest.HttpServerRequest) => {
  const query = new URL(request.url, "http://localhost").searchParams;
  return parsePreferences((name) => query.get(name) ?? request.headers[`x-slack-mcp-${name.replaceAll("_", "-")}`]);
};

export const ClientPreferencesMiddleware = HttpRouter.middleware<{ provides: ClientPreferences }>()((httpEffect) =>
  Effect.flatMap(Effect.service(HttpServerRequest.HttpServerRequest), (request) =>
    Result.match(preferencesOf(request), {
      onSuccess: (preferences) => Effect.provideService(httpEffect, ClientPreferences, preferences),
      onFailure: (invalid) =>
        Effect.as(
          Effect.logDebug("refused client preferences", invalid.message),
          HttpServerResponse.jsonUnsafe({ error: "invalid_preferences", message: invalid.message }, { status: 400 }),
        ),
    }),
  ),
);
