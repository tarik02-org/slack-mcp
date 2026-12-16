import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlConnection from "effect/sql/SqlConnection";
import type * as Statement from "effect/sql/Statement";

import { SqlAtomic } from "./SqlAtomic.ts";

/** `SqlAtomic` as a transaction of the `SqlClient`. */
export const makeSqlAtomic = Effect.fn("makeSqlAtomic")(function* () {
  const sql = yield* SqlClient.SqlClient;

  const run = Effect.fn("SqlAtomic.run")(function* (statements: ReadonlyArray<Statement.Statement<SqlConnection.Row>>) {
    return yield* sql.withTransaction(Effect.all(statements));
  });

  return SqlAtomic.of({ run });
});

export const SqlAtomicLive = Layer.effect(SqlAtomic, makeSqlAtomic());
