/**
 * The domain services, composed. The runtime provides the platform under them: `SqlClient` and
 * `SqlAtomic`, `AuthDatabase`, `EgressClient`, `EventSource`, crypto, `HttpClient` and the config.
 */
import * as Layer from "effect/Layer";
import * as RateLimiter from "effect/persistence/RateLimiter";

import { HostedAuthLive } from "./auth/HostedAuthLive.ts";
import { PassthroughAuthLive } from "./auth/PassthroughAuthLive.ts";
import { RequestLimitsLive } from "./auth/RequestLimitsLive.ts";
import { UserTokensLive } from "./auth/UserTokensLive.ts";
import { SecretBoxLive } from "./crypto/SecretBoxLive.ts";
import { EventAuthorizationsLive } from "./events/EventAuthorizationsLive.ts";
import { SlackCallsLive } from "./mcp/tools/SlackCallsLive.ts";
import { MemberDirectoryLive } from "./mentions/MemberDirectoryLive.ts";
import { InstallationStoreLive } from "./storage/InstallationStoreLive.ts";
import { SubscriptionStoreLive } from "./storage/SubscriptionStoreLive.ts";
import { WebhookStoreLive } from "./storage/WebhookStoreLive.ts";
import { SubscriptionsLive } from "./subscriptions/SubscriptionsLive.ts";
import { DeliveryWorkerLive } from "./webhook/DeliveryWorkerLive.ts";
import { WebhooksLive } from "./webhook/WebhooksLive.ts";

export const ServicesLive = SubscriptionsLive.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      PassthroughAuthLive,
      HostedAuthLive,
      EventAuthorizationsLive,
      MemberDirectoryLive,
      SlackCallsLive,
      WebhooksLive,
      DeliveryWorkerLive,
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(UserTokensLive, RequestLimitsLive)),
  Layer.provideMerge(SecretBoxLive),
  Layer.provideMerge(Layer.mergeAll(WebhookStoreLive, SubscriptionStoreLive, InstallationStoreLive)),
  Layer.provideMerge(RateLimiter.layer),
  Layer.provideMerge(RateLimiter.layerStoreMemory),
);
