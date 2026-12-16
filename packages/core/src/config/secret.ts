import * as Schema from "effect/Schema";

/**
 * Where a secret comes from, as the YAML tags write it: `!env NAME`, `!env? NAME`, `!file /path`.
 * The loader replaces each reference with the value before decoding, so decoded configuration
 * holds only `Redacted` secrets.
 */
export const SecretRef = Schema.Union([
  Schema.TaggedStruct("Env", { name: Schema.String, optional: Schema.Boolean }),
  Schema.TaggedStruct("File", { path: Schema.String }),
]);
export type SecretRef = typeof SecretRef.Type;

/** A secret field: a string in the resolved tree, `Redacted` once decoded. */
export const Secret = Schema.RedactedFromValue(Schema.String);
