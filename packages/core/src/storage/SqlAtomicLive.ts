import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { SqlAtomic } from "./SqlAtomic.ts";

/** `SqlAtomic` as a transaction of the `SqlClient`. */
export const makeSqlAtomic = Effect.fn("makeSqlAtomic")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return SqlAtomic.of({ run: (statements) => sql.withTransaction(Effect.all(statements)) });
});

export const SqlAtomicLive = Layer.effect(SqlAtomic, makeSqlAtomic());
