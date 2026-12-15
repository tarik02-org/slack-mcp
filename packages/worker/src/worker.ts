/**
 * The Cloudflare Worker. `fetch` serves stateless MCP (`2026-07-28`), the Slack Events API, hosted
 * sign-in and webhook secret claims; work after a response runs under `waitUntil`, followed by a
 * delivery tick. `scheduled` (cron, every minute) runs the subscription sweep and retries webhook
 * deliveries. The app is built once per isolate, on its first event.
 */
import type { ExecutionContext, ScheduledController } from "@cloudflare/workers-types";
import { Background } from "@slack-mcp/core/Background";
import { EventSourceNone } from "@slack-mcp/core/events/EventSourceLive";
import { HostedRoutesLive } from "@slack-mcp/core/http/hosted-routes";
import { RoutesLive } from "@slack-mcp/core/http/routes";
import { McpStatelessLive } from "@slack-mcp/core/mcp/McpLive";
import { ObservabilityLive } from "@slack-mcp/core/observability/ObservabilityLive";
import { ServicesLive } from "@slack-mcp/core/services";
import { Subscriptions } from "@slack-mcp/core/subscriptions/Subscriptions";
import { DeliveryWorker } from "@slack-mcp/core/webhook/DeliveryWorker";
import * as Context from "effect/Context";
import * as Aead from "effect/crypto/Aead";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as WebCrypto from "effect/crypto/WebCrypto";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { AuthDatabaseD1 } from "./AuthDatabaseD1.ts";
import { ServerConfigWorker } from "./config.ts";
import { EgressClientFetch } from "./EgressClientFetch.ts";
import type { Env } from "./env.ts";
import { D1Live } from "./storage/D1Live.ts";

const CryptoWeb = Layer.mergeAll(Aead.layerWebCrypto, Mac.layerWebCrypto, Digest.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
  Layer.provide(WebCrypto.layer(globalThis.crypto)),
);

const tick = Effect.flatMap(Effect.service(DeliveryWorker), (worker) => worker.tick);
const sweep = Effect.flatMap(Effect.service(Subscriptions), (subscriptions) => subscriptions.sweep);

const makeApp = (env: Env) => {
  // One MemoMap: the HTTP handler and the runtime for cron and `waitUntil` share the same services.
  const memoMap = Layer.makeMemoMapUnsafe();
  const Services = ServicesLive.pipe(
    Layer.provideMerge(Layer.mergeAll(EventSourceNone, EgressClientFetch, AuthDatabaseD1(env.DB), D1Live(env.DB))),
    Layer.provideMerge(ObservabilityLive),
    Layer.provideMerge(ServerConfigWorker(env)),
    Layer.provideMerge(Layer.mergeAll(FetchHttpClient.layer, CryptoWeb)),
  );
  const runtime = ManagedRuntime.make(Services, { memoMap });
  const web = HttpRouter.toWebHandler(
    Layer.mergeAll(McpStatelessLive, RoutesLive, HostedRoutesLive).pipe(Layer.provideMerge(Services)),
    { memoMap },
  );
  return { runtime, handler: web.handler };
};

let app: ReturnType<typeof makeApp> | undefined;
const appFor = (env: Env) => {
  app ??= makeApp(env);
  return app;
};

export default {
  async fetch(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
    const { runtime, handler } = appFor(env);
    const background = Background.of({
      run: (effect) => Effect.sync(() => context.waitUntil(runtime.runPromise(Effect.andThen(effect, tick)))),
    });
    const response = await handler(request, Context.make(Background, background));
    if (request.method === "POST") {
      // A tool call may have queued a webhook delivery (a test event, an ended subscription).
      context.waitUntil(runtime.runPromise(tick));
    }
    return response;
  },

  async scheduled(_controller: ScheduledController, env: Env, context: ExecutionContext): Promise<void> {
    const { runtime } = appFor(env);
    context.waitUntil(runtime.runPromise(Effect.andThen(sweep, tick)));
  },
};
