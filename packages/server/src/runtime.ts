/** The server's live services, composed. Entry points add the platform and the HTTP server. */
import * as Layer from "effect/Layer";
import * as RateLimiter from "effect/persistence/RateLimiter";

import { AuthDatabaseNode } from "./auth/AuthDatabaseNode.ts";
import { HostedAuthLive } from "./auth/HostedAuthLive.ts";
import { PassthroughAuthLive } from "./auth/PassthroughAuthLive.ts";
import { UserTokensLive } from "./auth/UserTokensLive.ts";
import { SecretBoxLive } from "./crypto/SecretBoxLive.ts";
import { EventAuthorizationsLive } from "./events/EventAuthorizationsLive.ts";
import { EventSourceLive } from "./events/EventSourceLive.ts";
import { SlackCallsLive } from "./mcp/tools/SlackCallsLive.ts";
import { MemberDirectoryLive } from "./mentions/MemberDirectoryLive.ts";
import { InstallationStoreLive } from "./storage/InstallationStoreLive.ts";
import { SqlAtomicLive } from "./storage/SqlAtomicLive.ts";
import { SqlLive } from "./storage/SqlLive.ts";
import { SubscriptionStoreLive } from "./storage/SubscriptionStoreLive.ts";
import { WebhookStoreLive } from "./storage/WebhookStoreLive.ts";
import { SubscriptionsLive } from "./subscriptions/SubscriptionsLive.ts";
import { DeliveryWorkerLive } from "./webhook/DeliveryWorkerLive.ts";
import { EgressClientLive } from "./webhook/EgressClientLive.ts";
import { WebhooksLive } from "./webhook/WebhooksLive.ts";

const StorageLive = Layer.mergeAll(WebhookStoreLive, SubscriptionStoreLive, InstallationStoreLive).pipe(
  Layer.provide(SqlAtomicLive),
  Layer.provideMerge(SqlLive),
);

export const ServicesLive = SubscriptionsLive.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      PassthroughAuthLive,
      HostedAuthLive,
      EventSourceLive,
      EventAuthorizationsLive,
      MemberDirectoryLive,
      SlackCallsLive,
      WebhooksLive,
      DeliveryWorkerLive,
    ),
  ),
  Layer.provideMerge(UserTokensLive),
  Layer.provideMerge(AuthDatabaseNode),
  Layer.provideMerge(Layer.mergeAll(SecretBoxLive, EgressClientLive)),
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(RateLimiter.layer),
  Layer.provideMerge(RateLimiter.layerStoreMemory),
);
