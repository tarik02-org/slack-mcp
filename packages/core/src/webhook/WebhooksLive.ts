import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { isoAt } from "../timestamp.ts";
import { ServerConfig } from "../config/ServerConfig.ts";
import { SecretBox } from "../crypto/SecretBox.ts";
import { checkWebhookSecret } from "../signing/hmac.ts";
import { WebhookStore } from "../storage/WebhookStore.ts";
import { ClaimInvalid, WebhookNotFound, WebhookRejected } from "./error.ts";
import { EgressClient } from "./EgressClient.ts";
import { encodeWebhookBodyJson } from "./schema.ts";
import type { WebhookFormat } from "./schema.ts";
import { Webhooks } from "./Webhooks.ts";
import type { WebhookEvent } from "./Webhooks.ts";

const claimLifetime = Duration.minutes(15);
const utf8 = new TextEncoder();

export const secretContext = (webhookId: string) => `webhook:secret:${webhookId}`;

export const makeWebhooks = Effect.fn("makeWebhooks")(function* () {
  const config = yield* ServerConfig;
  const store = yield* WebhookStore;
  const box = yield* SecretBox;
  const egress = yield* EgressClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;

  const hashNonce = (nonce: string) => digest.digestHex(Digest.sha256, utf8.encode(nonce));

  const owned = Effect.fn("Webhooks.owned")(function* (owner: string, id: string) {
    const stored = yield* store.find(id);
    if (Option.isNone(stored) || stored.value.webhook.owner !== owner) {
      return yield* new WebhookNotFound({ message: `no webhook ${id}`, id });
    }
    return stored.value;
  });

  const issueClaim = Effect.fn("Webhooks.issueClaim")(function* (webhookId: string) {
    const nonce = Base64Url.encode(yield* random.randomBytes(32));
    const expiresAt = (yield* Clock.currentTimeMillis) + Duration.toMillis(claimLifetime);
    yield* store.putClaim(webhookId, yield* hashNonce(nonce), expiresAt);
    const url = new URL(`/webhooks/${webhookId}/secret`, config.server.publicUrl);
    url.searchParams.set("claim", nonce);
    return { claimUrl: url.href, expiresAt: isoAt(expiresAt) };
  });

  /** Standard Webhooks secrets are `whsec_` + base64 bytes; GitHub-style use the same text as their key. */
  const newSecret = Effect.map(random.randomBytes(32), (bytes) => Redacted.make(`whsec_${Base64.encode(bytes)}`));

  const checkProvided = Effect.fn("Webhooks.checkProvided")(function* (
    format: WebhookFormat,
    secret: Option.Option<Redacted.Redacted>,
  ) {
    if (Option.isSome(secret)) {
      yield* checkWebhookSecret(format, secret.value).pipe(
        Effect.catchTag("SecretMalformed", (error) =>
          Effect.fail(new WebhookRejected({ message: error.message, reason: "InvalidSecret" })),
        ),
      );
    }
  });

  const create = Effect.fn("Webhooks.create")(function* (
    owner: string,
    request: {
      readonly url: string;
      readonly format: WebhookFormat;
      readonly secret: Option.Option<Redacted.Redacted>;
    },
  ) {
    yield* checkProvided(request.format, request.secret);
    yield* egress.check(request.url).pipe(
      Effect.catchTags({
        EgressBlocked: (error) =>
          Effect.fail(
            new WebhookRejected({
              message: error.message,
              reason: error.reason === "InvalidAddress" ? "BlockedAddress" : error.reason,
            }),
          ),
        EgressUnreachable: (error) =>
          Effect.fail(new WebhookRejected({ message: error.message, reason: "Unreachable", cause: error })),
      }),
    );
    if ((yield* store.listByOwner(owner)).length >= config.limits.maxWebhooks) {
      return yield* new WebhookRejected({
        message: `at most ${config.limits.maxWebhooks} webhooks`,
        reason: "TooManyWebhooks",
      });
    }
    const id = `wh_${yield* random.uuidV4()}`;
    const webhook = {
      id,
      owner,
      url: request.url,
      format: request.format,
      active: true,
      consecutiveFailures: 0,
      createdAt: yield* Clock.currentTimeMillis,
    };
    const secret = Option.isSome(request.secret) ? request.secret.value : yield* newSecret;
    yield* store.insert({ webhook, sealedSecret: yield* box.seal(secret, secretContext(id)) });
    // The host only: a webhook URL may carry a credential in its path or query.
    yield* Effect.logInfo("webhook created").pipe(
      Effect.annotateLogs({ webhook: id, host: new URL(request.url).host, format: request.format }),
    );
    return { webhook, claim: Option.isSome(request.secret) ? Option.none() : Option.some(yield* issueClaim(id)) };
  });

  const list = Effect.fn("Webhooks.list")(function* (owner: string) {
    return yield* store.listByOwner(owner);
  });

  const get = Effect.fn("Webhooks.get")(function* (owner: string, id: string) {
    return (yield* owned(owner, id)).webhook;
  });

  const removeOwnedBy = Effect.fn("Webhooks.removeOwnedBy")(function* (owner: string) {
    yield* store.removeByOwner(owner);
  });

  const remove = Effect.fn("Webhooks.remove")(function* (owner: string, id: string) {
    yield* owned(owner, id);
    yield* store.remove(id);
    yield* Effect.logInfo("webhook deleted").pipe(Effect.annotateLogs({ webhook: id }));
  });

  const rotateSecret = Effect.fn("Webhooks.rotateSecret")(function* (
    owner: string,
    id: string,
    provided: Option.Option<Redacted.Redacted>,
  ) {
    const { webhook } = yield* owned(owner, id);
    yield* checkProvided(webhook.format, provided);
    const secret = Option.isSome(provided) ? provided.value : yield* newSecret;
    yield* store.replaceSecret(id, yield* box.seal(secret, secretContext(id)));
    yield* Effect.logInfo("webhook secret rotated").pipe(Effect.annotateLogs({ webhook: id }));
    return Option.isSome(provided) ? Option.none() : Option.some(yield* issueClaim(id));
  });

  const publish = Effect.fn("Webhooks.publish")(function* (webhookId: string, event: WebhookEvent) {
    const stored = yield* store.find(webhookId);
    if (Option.isNone(stored) || !stored.value.webhook.active) {
      yield* Effect.logDebug("webhook event dropped: webhook gone or inactive").pipe(
        Effect.annotateLogs({ webhook: webhookId, type: event.type }),
      );
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    const payload = yield* encodeWebhookBodyJson({ type: event.type, timestamp: isoAt(now), data: event.data }).pipe(
      Effect.orDie,
    );
    yield* store.enqueue({
      id: `dlv_${yield* random.uuidV4()}`,
      webhookId,
      eventId: event.id,
      eventType: event.type,
      payload,
      createdAt: now,
    });
  });

  const test = Effect.fn("Webhooks.test")(function* (owner: string, id: string) {
    yield* owned(owner, id);
    yield* publish(id, {
      id: `test_${yield* random.uuidV4()}`,
      type: "webhook.test",
      data: { message: "a test delivery from slack-mcp" },
    });
  });

  const deliveries = Effect.fn("Webhooks.deliveries")(function* (owner: string, id: string, limit: number) {
    yield* owned(owner, id);
    return yield* store.deliveries(id, Math.min(Math.max(limit, 1), 100));
  });

  const invalid = new ClaimInvalid({ message: "this link is unknown, already used, or expired" });
  // The caller only learns the link failed; the log says the stored secret would not open.
  const unopenable = (error: Cause.YieldableError) =>
    Effect.logError("a webhook secret could not be opened for its claim", Cause.fail(error)).pipe(
      Effect.andThen(Effect.fail(invalid)),
    );
  const claim = Effect.fn("Webhooks.claim")(function* (id: string, nonce: string) {
    const claimed = yield* store.takeClaim(yield* hashNonce(nonce), yield* Clock.currentTimeMillis);
    if (Option.isNone(claimed) || claimed.value !== id) {
      return yield* invalid;
    }
    const stored = yield* store.find(id);
    if (Option.isNone(stored)) {
      return yield* invalid;
    }
    return yield* box.open(stored.value.sealedSecret, secretContext(id)).pipe(
      Effect.catchTags({
        SecretUnreadable: (error) => unopenable(error),
        EncryptionUnavailable: (error) => unopenable(error),
      }),
    );
  });

  return Webhooks.of({
    create,
    list,
    get,
    remove,
    removeOwnedBy,
    rotateSecret,
    test,
    deliveries,
    publish,
    claim,
  });
});

export const WebhooksLive = Layer.effect(Webhooks, makeWebhooks());
