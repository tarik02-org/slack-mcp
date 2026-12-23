/** HMAC-SHA256 signatures of the formats this server signs and verifies, on Effect `Mac`. */
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { WebhookFormat } from "../webhook/schema.ts";

const utf8 = new TextEncoder();

export class SecretMalformed extends Schema.TaggedError<SecretMalformed, { readonly brand: unique symbol }>()(
  "SecretMalformed",
  { message: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

const hmacSha256 = Effect.fnUntraced(function* (key: Uint8Array, data: string) {
  const mac = yield* Mac.Mac;
  return yield* mac.sign(yield* Mac.key(Mac.hmacSha256, key), utf8.encode(data));
});

const standardWebhookKey = Effect.fnUntraced(function* (secret: Redacted.Redacted) {
  const key = Base64.decode(Redacted.value(secret).replace(/^whsec_/, ""));
  if (Result.isFailure(key)) {
    // No cause: the decoding error quotes its input, the secret.
    return yield* new SecretMalformed({ message: "a Standard Webhooks secret is whsec_ and base64" });
  }
  return key.success;
});

/** Answers a caller's own `secret` if it can sign webhooks of `format`. */
export const checkWebhookSecret = Effect.fn("Signing.checkWebhookSecret")(function* (
  format: WebhookFormat,
  secret: Redacted.Redacted,
) {
  if (format === "GitHub" && Redacted.value(secret) === "") {
    return yield* new SecretMalformed({ message: "a GitHub webhook secret must not be empty" });
  }
  if (format === "StandardWebhooks") {
    const key = yield* standardWebhookKey(secret);
    if (!Redacted.value(secret).startsWith("whsec_") || key.length === 0) {
      return yield* new SecretMalformed({ message: "a Standard Webhooks secret is whsec_ and base64" });
    }
  }
  return secret;
});

/**
 * Standard Webhooks (`webhook-signature`): `v1,` and the base64 HMAC-SHA256 of `id.timestamp.body`,
 * keyed by the bytes of a `whsec_<base64>` secret.
 */
export const standardWebhookSignature = Effect.fn("Signing.standardWebhook")(function* (
  secret: Redacted.Redacted,
  id: string,
  timestampSeconds: number,
  body: string,
) {
  const key = yield* standardWebhookKey(secret);
  return `v1,${Base64.encode(yield* hmacSha256(key, `${id}.${timestampSeconds}.${body}`))}`;
});

/** GitHub (`X-Hub-Signature-256`): `sha256=` and the hex HMAC-SHA256 of the body, keyed by the secret's text. */
export const githubSignature = Effect.fn("Signing.github")(function* (secret: Redacted.Redacted, body: string) {
  return `sha256=${Hex.encode(yield* hmacSha256(utf8.encode(Redacted.value(secret)), body))}`;
});

const slackBase = (timestamp: string | number, body: string) => utf8.encode(`v0:${timestamp}:${body}`);

/** Slack request signing (`X-Slack-Signature`): `v0=` and the hex HMAC-SHA256 of `v0:timestamp:body`. */
export const slackSignature = Effect.fn("Signing.slack")(function* (
  signingSecret: Redacted.Redacted,
  timestampSeconds: number,
  body: string,
) {
  return `v0=${Hex.encode(yield* hmacSha256(utf8.encode(Redacted.value(signingSecret)), `v0:${timestampSeconds}:${body}`))}`;
});

/** Slack rejects replays older than five minutes; so does this server. */
const maxSkewSeconds = 5 * 60;

/** Whether a Slack request is signed by `signingSecret` and fresh at `nowSeconds`. */
export const verifySlackRequest = Effect.fn("Signing.verifySlackRequest")(function* (
  signingSecret: Redacted.Redacted,
  request: { readonly timestamp: string; readonly signature: string; readonly body: string },
  nowSeconds: number,
) {
  const timestamp = Number(request.timestamp);
  if (!Number.isInteger(timestamp) || Math.abs(nowSeconds - timestamp) > maxSkewSeconds) {
    return false;
  }
  const provided = Hex.decode(request.signature.replace(/^v0=/, ""));
  if (!request.signature.startsWith("v0=") || Result.isFailure(provided)) {
    return false;
  }
  const mac = yield* Mac.Mac;
  const key = yield* Mac.key(Mac.hmacSha256, utf8.encode(Redacted.value(signingSecret)));
  return yield* mac.verify(key, provided.success, slackBase(request.timestamp, request.body));
});
