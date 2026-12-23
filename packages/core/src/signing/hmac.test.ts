import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import {
  checkWebhookSecret,
  githubSignature,
  slackSignature,
  standardWebhookSignature,
  verifySlackRequest,
} from "./hmac.ts";

// Test vectors from each format's own documentation.
const slackSecret = Redacted.make("8f742231b10e8888abcd99yyyzzz85a5");
const slackBody =
  "token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c";
const slackExpected = "v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503";

describe("signatures", () => {
  it.effect("signs Standard Webhooks", () =>
    Effect.gen(function* () {
      const signature = yield* standardWebhookSignature(
        Redacted.make("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"),
        "msg_p5jXN8AQM9LWM0D4loKWxJek",
        1614265330,
        '{"test": 2432232314}',
      );
      expect(signature).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
    }).pipe(Effect.provide(NodeCrypto.layerMac)),
  );

  it.effect("signs GitHub webhooks", () =>
    Effect.gen(function* () {
      const signature = yield* githubSignature(Redacted.make("It's a Secret to Everybody"), "Hello, World!");
      expect(signature).toBe("sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17");
    }).pipe(Effect.provide(NodeCrypto.layerMac)),
  );

  it.effect("signs Slack requests", () =>
    Effect.gen(function* () {
      expect(yield* slackSignature(slackSecret, 1531420618, slackBody)).toBe(slackExpected);
    }).pipe(Effect.provide(NodeCrypto.layerMac)),
  );

  it.effect("verifies Slack requests: signature, tampering, and freshness", () =>
    Effect.gen(function* () {
      const request = { timestamp: "1531420618", signature: slackExpected, body: slackBody };
      expect(yield* verifySlackRequest(slackSecret, request, 1531420618 + 60)).toBe(true);
      expect(yield* verifySlackRequest(slackSecret, { ...request, body: `${slackBody}&x=1` }, 1531420618)).toBe(false);
      expect(yield* verifySlackRequest(slackSecret, request, 1531420618 + 301)).toBe(false);
      expect(yield* verifySlackRequest(slackSecret, { ...request, signature: "v1=00" }, 1531420618)).toBe(false);
    }).pipe(Effect.provide(NodeCrypto.layerMac)),
  );
});

describe("provided webhook secrets", () => {
  it.effect("accepts whsec_ and base64 for Standard Webhooks, any text for GitHub", () =>
    Effect.gen(function* () {
      yield* checkWebhookSecret("StandardWebhooks", Redacted.make("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"));
      yield* checkWebhookSecret("GitHub", Redacted.make("It's a Secret to Everybody"));
    }),
  );

  it.effect.each([
    { format: "StandardWebhooks", secret: "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw" },
    { format: "StandardWebhooks", secret: "whsec_not base64!" },
    { format: "StandardWebhooks", secret: "whsec_" },
    { format: "GitHub", secret: "" },
  ] as const)("rejects $secret for $format", ({ format, secret }) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(checkWebhookSecret(format, Redacted.make(secret)));
      expect(error._tag).toBe("SecretMalformed");
    }),
  );

  it.effect("does not quote a rejected secret", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(checkWebhookSecret("StandardWebhooks", Redacted.make("whsec_not base64!")));
      expect(error.message).not.toContain("not base64!");
      expect(error.cause).toBeUndefined();
    }),
  );
});
