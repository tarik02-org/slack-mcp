import * as Schema from "effect/Schema";

/** The database failed or held a row this version cannot read. Carries the operation, never row data. */
export class StorageError extends Schema.TaggedError<StorageError, { readonly brand: unique symbol }>()(
  "StorageError",
  { message: Schema.String, operation: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}
