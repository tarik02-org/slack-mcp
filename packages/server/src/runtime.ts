/** The server's live services, composed. Entry points add the platform and the HTTP server. */
import * as Layer from "effect/Layer";
import * as RateLimiter from "effect/persistence/RateLimiter";

import { PassthroughAuthLive } from "./auth/PassthroughAuthLive.ts";
import { SecretBoxLive } from "./crypto/SecretBoxLive.ts";
import { EventAuthorizationsLive } from "./events/EventAuthorizationsLive.ts";
import { EventSourceLive } from "./events/EventSourceLive.ts";
import { MemberDirectoryLive } from "./mentions/MemberDirectoryLive.ts";
import { SqlLive } from "./storage/SqlLive.ts";
import { WebhookStoreLive } from "./storage/WebhookStoreLive.ts";
import { DeliveryWorkerLive } from "./webhook/DeliveryWorkerLive.ts";
import { EgressClientLive } from "./webhook/EgressClientLive.ts";
import { WebhooksLive } from "./webhook/WebhooksLive.ts";

const WebhooksStack = Layer.mergeAll(WebhooksLive, DeliveryWorkerLive).pipe(
  Layer.provideMerge(Layer.mergeAll(WebhookStoreLive, SecretBoxLive, EgressClientLive)),
  Layer.provideMerge(SqlLive),
);

export const ServicesLive = Layer.mergeAll(
  PassthroughAuthLive,
  EventSourceLive,
  EventAuthorizationsLive,
  MemberDirectoryLive,
  WebhooksStack,
).pipe(Layer.provideMerge(RateLimiter.layer), Layer.provideMerge(RateLimiter.layerStoreMemory));
