import * as Schema from "effect/Schema";

/** The configuration file is not valid YAML. Carries the parser's position, never the text. */
export class ConfigSyntaxError extends Schema.TaggedError<ConfigSyntaxError, { readonly brand: unique symbol }>()(
  "ConfigSyntaxError",
  { message: Schema.String, path: Schema.String },
) {}

/** A secret reference could not be resolved. */
export class SecretUnavailable extends Schema.TaggedError<SecretUnavailable, { readonly brand: unique symbol }>()(
  "SecretUnavailable",
  {
    message: Schema.String,
    reason: Schema.Literals(["EnvMissing", "FileUnreadable"]),
    /** The variable name or file path; never the value. */
    source: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

/** The configuration does not match its schema. */
export class ConfigInvalid extends Schema.TaggedError<ConfigInvalid, { readonly brand: unique symbol }>()(
  "ConfigInvalid",
  { message: Schema.String, path: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

export type ConfigError = ConfigSyntaxError | SecretUnavailable | ConfigInvalid;
