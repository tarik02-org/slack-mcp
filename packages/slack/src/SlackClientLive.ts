import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";

import { authorize } from "./credential.ts";
import type { Credential } from "./credential.ts";
import { SlackClient } from "./SlackClient.ts";

export interface SlackClientOptions {
  readonly credential: Credential;
  /** Defaults to `https://slack.com/api/`; tests point it at a local fake. */
  readonly apiUrl?: string;
}

export const defaultApiUrl = "https://slack.com/api/";

export const makeSlackClient = Effect.fn("makeSlackClient")(function* (options: SlackClientOptions) {
  const http = yield* HttpClient.HttpClient;
  return SlackClient.of(
    http.pipe(
      HttpClient.mapRequest((request) =>
        request.pipe(HttpClientRequest.prependUrl(options.apiUrl ?? defaultApiUrl), authorize(options.credential)),
      ),
    ),
  );
});

export const SlackClientLive = (options: SlackClientOptions) => Layer.effect(SlackClient, makeSlackClient(options));
