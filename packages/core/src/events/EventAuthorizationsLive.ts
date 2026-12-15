import * as Credential from "@slack-mcp/slack/credential";
import { SlackClientLive } from "@slack-mcp/slack/client-live";
import * as AppsEventAuthorizations from "@slack-mcp/slack/web/apps-event-authorizations";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";

import { ServerConfig } from "../config/ServerConfig.ts";
import type { EventCallback } from "./event.ts";
import { EventAuthorizations } from "./EventAuthorizations.ts";

/** Pages of `apps.event.authorizations.list` read per context; large enterprise grids stop here. */
const maxPages = 10;

interface Lookup {
  readonly appToken: Redacted.Redacted;
  readonly eventContext: string;
}

export const makeEventAuthorizations = Effect.fn("makeEventAuthorizations")(function* () {
  const config = yield* ServerConfig;
  const http = yield* HttpClient.HttpClient;

  const fetchAll = Effect.fn("EventAuthorizations.fetch")(function* (lookup: Lookup) {
    const users = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const answer = yield* AppsEventAuthorizations.list({
        event_context: lookup.eventContext,
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const authorization of answer.authorizations) {
        if (authorization.user_id !== undefined) {
          users.add(authorization.user_id);
        }
      }
      cursor = answer.response_metadata?.next_cursor;
      if (cursor === undefined || cursor === "") {
        break;
      }
    }
    return users;
  });

  // Keyed by token and context (plain objects and Redacted compare by value): a context's audience does not change within minutes.
  const cache = yield* Cache.makeWith(
    (lookup: Lookup) =>
      fetchAll(lookup).pipe(
        Effect.provide(
          SlackClientLive({
            credential: Credential.Credential.AppToken({ token: lookup.appToken }),
            apiUrl: config.server.slackApiUrl,
          }),
        ),
        Effect.provideService(HttpClient.HttpClient, http),
      ),
    {
      capacity: 2_000,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(5) : Duration.seconds(30)),
    },
  );

  const authorizedAmong = Effect.fn("EventAuthorizations.authorizedAmong")(function* (
    appToken: Redacted.Redacted,
    callback: EventCallback,
    candidates: ReadonlySet<string>,
  ) {
    // Payloads without the field predate it and were sent to one installation only.
    if (callback.authorizations === undefined) {
      return candidates;
    }
    const listed = new Set(callback.authorizations.map((authorization) => authorization.user_id));
    const unlisted = [...candidates].filter((user) => !listed.has(user));
    if (unlisted.length === 0 || callback.event_context === undefined) {
      return new Set([...candidates].filter((user) => listed.has(user)));
    }
    const all = yield* Cache.get(cache, { appToken, eventContext: callback.event_context }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("apps.event.authorizations.list failed; delivering to listed users only").pipe(
          Effect.annotateLogs({ error: error._tag }),
          Effect.as(new Set<string>()),
        ),
      ),
    );
    return new Set([...candidates].filter((user) => listed.has(user) || all.has(user)));
  });

  return EventAuthorizations.of({ authorizedAmong });
});

export const EventAuthorizationsLive = Layer.effect(EventAuthorizations, makeEventAuthorizations());
