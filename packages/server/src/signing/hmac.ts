/**
 * Signatures of the formats this server signs and verifies. Standard Webhooks and GitHub use their
 * reference libraries; Slack has none outside Bolt, so its HMAC runs on Effect `Mac`.
 */
import { sign as signGithub } from "@octokit/webhooks-methods";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { Webhook } from "standardwebhooks";

const utf8 = new TextEncoder();

export class SecretMalformed extends Schema.TaggedError<SecretMalformed, { readonly brand: unique symbol }>()(
  "SecretMalformed",
  { message: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

/** Standard Webhooks (`webhook-signature`). */
export const standardWebhookSignature = Effect.fn("Signing.standardWebhook")(function* (
  secret: Redacted.Redacted,
  id: string,
  timestampSeconds: number,
  body: string,
) {
  return yield* Effect.try({
    try: () => new Webhook(Redacted.value(secret)).sign(id, new Date(timestampSeconds * 1000), body),
    catch: (cause) => new SecretMalformed({ message: "a Standard Webhooks secret is whsec_ and base64", cause }),
  });
});

/** GitHub (`X-Hub-Signature-256`). */
export const githubSignature = Effect.fn("Signing.github")(function* (secret: Redacted.Redacted, body: string) {
  return yield* Effect.tryPromise({
    try: () => signGithub(Redacted.value(secret), body),
    catch: (cause) => new SecretMalformed({ message: "a GitHub webhook secret is not empty", cause }),
  });
});

const slackBase = (timestamp: string | number, body: string) => utf8.encode(`v0:${timestamp}:${body}`);

/** Slack request signing (`X-Slack-Signature`): `v0=` and the hex HMAC-SHA256 of `v0:timestamp:body`. */
export const slackSignature = Effect.fn("Signing.slack")(function* (
  signingSecret: Redacted.Redacted,
  timestampSeconds: number,
  body: string,
) {
  const mac = yield* Mac.Mac;
  const key = yield* Mac.key(Mac.hmacSha256, utf8.encode(Redacted.value(signingSecret)));
  return `v0=${Hex.encode(yield* mac.sign(key, slackBase(timestampSeconds, body)))}`;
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
