import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";

import { StorageError } from "./error.ts";

/**
 * Every store failure as one `StorageError` naming its operation. A database failure keeps its
 * cause (the driver's error, no SQL parameters); an unreadable row does not, since a schema issue
 * quotes the row's values.
 */
export const failing =
  (operation: string) =>
  <A, R>(effect: Effect.Effect<A, SqlError.SqlError | Schema.SchemaError, R>) =>
    effect.pipe(
      Effect.catchTags({
        SqlError: (cause) =>
          Effect.fail(new StorageError({ message: `storage failed: ${operation}`, operation, cause })),
        SchemaError: () => Effect.fail(new StorageError({ message: `unreadable row: ${operation}`, operation })),
      }),
    );
