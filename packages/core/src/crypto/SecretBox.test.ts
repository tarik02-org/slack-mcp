import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import { ServerConfig } from "../config/ServerConfig.ts";
import type { AppConfig } from "../config/schema.ts";
import { SecretBox } from "./SecretBox.ts";
import { SecretBoxLive } from "./SecretBoxLive.ts";

const config = (encryptionKey: string | undefined) =>
  Layer.succeed(ServerConfig, {
    server: {
      publicUrl: "http://localhost",
      host: "127.0.0.1",
      port: 8080,
      database: ":memory:",
      slackApiUrl: "https://slack.com/api/",
      slackAuthorizeUrl: "https://slack.com/oauth/v2/authorize",
      ...(encryptionKey === undefined ? {} : { encryptionKey: Redacted.make(encryptionKey) }),
    },
    limits: { requestsPerSecond: 5, addressRequestsPerSecond: 20, maxSubscriptions: 20, maxWebhooks: 20 },
    apps: [],
    passthrough: {
      enabled: true,
      allowedApps: [],
      attribution: { footer: "x" },
    },
    webhooks: { egress: { allow: [] }, retry: { maxAttempts: 8, initialDelaySeconds: 10, deactivateAfter: 20 } },
    subscriptions: { backfillDays: 7, idleDays: 7 },
  } satisfies AppConfig);

const box = (key: string | undefined) =>
  SecretBoxLive.pipe(Layer.provide([config(key), NodeCrypto.layerAead, NodeCrypto.layerSecureRandom]));
const key = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

describe("secrets at rest", () => {
  it.effect("opens what it sealed, in the same context only", () =>
    Effect.gen(function* () {
      const secrets = yield* SecretBox;
      const sealed = yield* secrets.seal(Redacted.make("whsec_abc"), "webhook:secret:w1");
      expect(sealed).not.toContain("whsec_abc");
      expect(Redacted.value(yield* secrets.open(sealed, "webhook:secret:w1"))).toBe("whsec_abc");
      const moved = yield* Effect.flip(secrets.open(sealed, "webhook:secret:w2"));
      expect(moved._tag).toBe("SecretUnreadable");
    }).pipe(Effect.provide(box(key))),
  );

  it.effect("refuses to seal without a key", () =>
    Effect.gen(function* () {
      const secrets = yield* SecretBox;
      const error = yield* Effect.flip(secrets.seal(Redacted.make("x"), "c"));
      expect(error._tag).toBe("EncryptionUnavailable");
    }).pipe(Effect.provide(box(undefined))),
  );
});
