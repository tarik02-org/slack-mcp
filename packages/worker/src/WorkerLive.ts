/**
 * The server for request-scoped hosts (serverless, edge): stateless MCP (`2026-07-28`), the Slack
 * Events API, hosted sign-in and webhook secret claims, over `fetch`, Web Crypto and no Socket Mode.
 *
 * A host provides `ServerConfig`, `SqlClient` + `SqlAtomic` (migrated) and `AuthDatabase` under
 * `WorkerServicesLive`, `Background` per request (its `waitUntil`), and runs `scheduled` about
 * every minute and `deliverDue` after requests that may queue webhook deliveries.
 */
import { featuresOf } from "@slack-mcp/core/config/schema";
import { ServerConfig } from "@slack-mcp/core/config/ServerConfig";
import { EventSourceNone } from "@slack-mcp/core/events/EventSourceLive";
import { AddressLimitMiddleware } from "@slack-mcp/core/http/AddressLimitMiddleware";
import { HostedRoutesLive } from "@slack-mcp/core/http/hosted-routes";
import { RoutesLive } from "@slack-mcp/core/http/routes";
import { McpStatelessLive } from "@slack-mcp/core/mcp/McpLive";
import { ObservabilityLive } from "@slack-mcp/core/observability/ObservabilityLive";
import { ServicesLive } from "@slack-mcp/core/services";
import { Subscriptions } from "@slack-mcp/core/subscriptions/Subscriptions";
import { DeliveryWorker } from "@slack-mcp/core/webhook/DeliveryWorker";
import * as Aead from "effect/crypto/Aead";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as WebCrypto from "effect/crypto/WebCrypto";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";

import { EgressClientFetch } from "./EgressClientFetch.ts";

const CryptoWeb = Layer.mergeAll(Aead.layerWebCrypto, Mac.layerWebCrypto, Digest.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
  Layer.provide(WebCrypto.layer(globalThis.crypto)),
);

export const WorkerServicesLive = ServicesLive.pipe(
  Layer.provideMerge(Layer.mergeAll(EventSourceNone, EgressClientFetch)),
  Layer.provideMerge(ObservabilityLive),
  Layer.provideMerge(Layer.mergeAll(FetchHttpClient.layer, CryptoWeb)),
);

export const WorkerRoutesLive = Layer.mergeAll(McpStatelessLive, RoutesLive, HostedRoutesLive, AddressLimitMiddleware);

/** Attempts the webhook deliveries that are due, when webhooks are on. */
export const deliverDue = Effect.gen(function* () {
  if (featuresOf(yield* ServerConfig).webhooks) {
    yield* (yield* DeliveryWorker).tick;
  }
});

/** The minute's housekeeping: end expired subscriptions, then retry due deliveries. */
export const scheduled = Effect.gen(function* () {
  if (featuresOf(yield* ServerConfig).subscriptions) {
    yield* (yield* Subscriptions).sweep;
  }
  yield* deliverDue;
});
