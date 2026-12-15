import * as D1Client from "@effect/sql-d1/D1Client";
import { SqlAtomic } from "@slack-mcp/core/storage/SqlAtomic";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** D1 has no transactions; a batch is its all-or-nothing unit. */
export const SqlAtomicD1 = Layer.effect(
  SqlAtomic,
  Effect.map(Effect.service(D1Client.D1Client), (d1) => SqlAtomic.of({ run: (statements) => d1.batch(statements) })),
);
