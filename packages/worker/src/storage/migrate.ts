/** The schema migrations via Effect's migrator (runs non-transactionally on D1 via the `effect` patch). */
import { migrations } from "@slack-mcp/core/storage/migrations";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";

const run = Migrator.make({});

export const migrate = run({ loader: Migrator.fromRecord(migrations) });

export const MigrationsLive = Layer.effectDiscard(migrate);
