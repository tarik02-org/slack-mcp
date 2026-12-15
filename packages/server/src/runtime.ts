/** The Node process's services: the domain services on SQLite, Socket Mode, the pinned egress client. */
import { AuthDatabaseNode } from "./auth/AuthDatabaseNode.ts";
import { EventSourceLive } from "@slack-mcp/core/events/EventSourceLive";
import { ServicesLive } from "@slack-mcp/core/services";
import { SqlAtomicLive } from "@slack-mcp/core/storage/SqlAtomicLive";
import { SqlLive } from "./storage/SqlLive.ts";
import { EgressClientLive } from "./webhook/EgressClientLive.ts";
import * as Layer from "effect/Layer";

export const NodeServicesLive = ServicesLive.pipe(
  Layer.provideMerge(Layer.mergeAll(EventSourceLive, EgressClientLive, AuthDatabaseNode, SqlAtomicLive)),
  Layer.provideMerge(SqlLive),
);
