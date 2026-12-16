/** AES-256-GCM with `server.encryptionKey`; sealed values read `v1:<nonce base64>:<ciphertext base64>`. */
import * as Aead from "effect/crypto/Aead";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";

import { ServerConfig } from "../config/ServerConfig.ts";
import { EncryptionUnavailable, SecretBox, SecretUnreadable } from "./SecretBox.ts";

const utf8 = new TextEncoder();
const text = new TextDecoder();
const unreadable = new SecretUnreadable({ message: "a stored secret could not be decrypted" });

export const makeSecretBox = Effect.fn("makeSecretBox")(function* () {
  const config = yield* ServerConfig;
  const aead = yield* Aead.Aead;
  const random = yield* SecureRandom.SecureRandom;

  const configured = config.server.encryptionKey;
  const keyBytes = configured === undefined ? undefined : Base64.decode(Redacted.value(configured));
  if (keyBytes !== undefined && (Result.isFailure(keyBytes) || keyBytes.success.length !== 32)) {
    return yield* new EncryptionUnavailable({ message: "server.encryptionKey must be 32 bytes, base64" });
  }
  const key =
    keyBytes === undefined
      ? undefined
      : yield* Aead.key(Aead.aes256Gcm, keyBytes.success).pipe(
          Effect.catchTag("CryptoError", (cause) =>
            Effect.fail(new EncryptionUnavailable({ message: "server.encryptionKey is not a usable AES key", cause })),
          ),
        );
  const missing = new EncryptionUnavailable({ message: "set server.encryptionKey to store secrets" });

  const seal = Effect.fn("SecretBox.seal")(function* (secret: Redacted.Redacted, context: string) {
    if (key === undefined) {
      return yield* missing;
    }
    const nonce = yield* random.randomBytes(12);
    const sealed = yield* aead
      .encrypt(key, utf8.encode(Redacted.value(secret)), { nonce, aad: utf8.encode(context) })
      .pipe(Effect.orDie);
    return `v1:${Base64.encode(nonce)}:${Base64.encode(sealed)}`;
  });

  const open = Effect.fn("SecretBox.open")(function* (sealed: string, context: string) {
    if (key === undefined) {
      return yield* missing;
    }
    const [version, nonceText, cipherText] = sealed.split(":");
    const nonce = nonceText === undefined ? undefined : Base64.decode(nonceText);
    const cipher = cipherText === undefined ? undefined : Base64.decode(cipherText);
    if (
      version !== "v1" ||
      nonce === undefined ||
      cipher === undefined ||
      Result.isFailure(nonce) ||
      Result.isFailure(cipher)
    ) {
      return yield* unreadable;
    }
    const plain = yield* aead
      .decrypt(key, cipher.success, { nonce: nonce.success, aad: utf8.encode(context) })
      .pipe(
        Effect.catchTag("CryptoError", (cause) =>
          Effect.fail(new SecretUnreadable({ message: unreadable.message, cause })),
        ),
      );
    return Redacted.make(text.decode(plain));
  });

  return SecretBox.of({ seal, open });
});

export const SecretBoxLive = Layer.effect(SecretBox, makeSecretBox());
