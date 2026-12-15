/** The server's live services, composed. Entry points add the platform and the HTTP server. */
import * as Layer from "effect/Layer";
import * as RateLimiter from "effect/persistence/RateLimiter";

import { PassthroughAuthLive } from "./auth/PassthroughAuthLive.ts";
import { EventSourceLive } from "./events/EventSourceLive.ts";

export const ServicesLive = Layer.mergeAll(PassthroughAuthLive, EventSourceLive).pipe(
  Layer.provideMerge(RateLimiter.layer),
  Layer.provideMerge(RateLimiter.layerStoreMemory),
);
