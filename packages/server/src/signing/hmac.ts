/** HMAC signatures of the formats this server signs and verifies. */
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const utf8 = new TextEncoder();

export class SecretMalformed extends Schema.TaggedError<SecretMalformed, { readonly brand: unique symbol }>()(
  "SecretMalformed",
  { message: Schema.String },
) {}

const hmacSha256 = Effect.fnUntraced(function* (key: Uint8Array, data: string) {
  const mac = yield* Mac.Mac;
  return yield* mac.sign(yield* Mac.key(Mac.hmacSha256, key), utf8.encode(data));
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
  const encoded = Redacted.value(secret).replace(/^whsec_/, "");
  const key = Base64.decode(encoded);
  if (Result.isFailure(key)) {
    return yield* new SecretMalformed({ message: "a Standard Webhooks secret is whsec_ and base64" });
  }
  const tag = yield* hmacSha256(key.success, `${id}.${timestampSeconds}.${body}`);
  return `v1,${Base64.encode(tag)}`;
});

/** GitHub (`X-Hub-Signature-256`): `sha256=` and the hex HMAC-SHA256 of the body, keyed by the secret's text. */
export const githubSignature = Effect.fn("Signing.github")(function* (secret: Redacted.Redacted, body: string) {
  const tag = yield* hmacSha256(utf8.encode(Redacted.value(secret)), body);
  return `sha256=${Hex.encode(tag)}`;
});

/** Slack request signing (`X-Slack-Signature`): `v0=` and the hex HMAC-SHA256 of `v0:timestamp:body`. */
export const slackSignature = Effect.fn("Signing.slack")(function* (
  signingSecret: Redacted.Redacted,
  timestampSeconds: number,
  body: string,
) {
  const tag = yield* hmacSha256(utf8.encode(Redacted.value(signingSecret)), `v0:${timestampSeconds}:${body}`);
  return `v0=${Hex.encode(tag)}`;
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
  return yield* mac.verify(key, provided.success, utf8.encode(`v0:${request.timestamp}:${request.body}`));
});
