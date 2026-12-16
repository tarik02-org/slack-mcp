import * as D1Client from "@effect/sql-d1/D1Client";
import { SqlAtomic } from "@slack-mcp/core/storage/SqlAtomic";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as SqlConnection from "effect/sql/SqlConnection";
import type * as Statement from "effect/sql/Statement";

/** D1 has no transactions; a batch is its all-or-nothing unit. */
export const makeSqlAtomicD1 = Effect.fn("makeSqlAtomicD1")(function* () {
  const d1 = yield* D1Client.D1Client;

  const run = Effect.fn("SqlAtomic.run")(function* (statements: ReadonlyArray<Statement.Statement<SqlConnection.Row>>) {
    return yield* d1.batch(statements);
  });

  return SqlAtomic.of({ run });
});

export const SqlAtomicD1 = Layer.effect(SqlAtomic, makeSqlAtomicD1());
