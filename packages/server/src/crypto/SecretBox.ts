import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

/** A sealed value could not be opened: wrong key, wrong context, or tampered. Carries no plaintext. */
export class SecretUnreadable extends Schema.TaggedError<SecretUnreadable, { readonly brand: unique symbol }>()(
  "SecretUnreadable",
  { message: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

/** Hosted mode has no `server.encryptionKey`, so nothing can be stored encrypted. */
export class EncryptionUnavailable extends Schema.TaggedError<
  EncryptionUnavailable,
  { readonly brand: unique symbol }
>()("EncryptionUnavailable", { message: Schema.String, cause: Schema.optionalKey(Schema.Defect()) }) {}

/**
 * Encrypts secrets at rest. `context` binds a sealed value to where it is stored
 * (`webhook:secret:<id>`), so a value copied to another row does not open.
 */
export class SecretBox extends Context.Service<
  SecretBox,
  {
    readonly seal: (secret: Redacted.Redacted, context: string) => Effect.Effect<string, EncryptionUnavailable>;
    readonly open: (
      sealed: string,
      context: string,
    ) => Effect.Effect<Redacted.Redacted, SecretUnreadable | EncryptionUnavailable>;
  }
>()("@slack-mcp/server/SecretBox") {}
