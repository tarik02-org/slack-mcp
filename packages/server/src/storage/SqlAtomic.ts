import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as SqlConnection from "effect/sql/SqlConnection";
import type * as SqlError from "effect/sql/SqlError";
import type * as Statement from "effect/sql/Statement";

/**
 * Runs a fixed list of statements all-or-nothing and answers each one's rows, in order. A
 * transaction where the driver has them; D1, which has none, runs them as one atomic batch.
 * Statements cannot read each other's results in between, so dependent writes use subqueries.
 */
export class SqlAtomic extends Context.Service<
  SqlAtomic,
  {
    readonly run: (
      statements: ReadonlyArray<Statement.Statement<SqlConnection.Row>>,
    ) => Effect.Effect<ReadonlyArray<ReadonlyArray<SqlConnection.Row>>, SqlError.SqlError>;
  }
>()("@slack-mcp/server/SqlAtomic") {}
