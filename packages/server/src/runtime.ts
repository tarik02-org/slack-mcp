/** The Node process's services: the domain services on SQLite, Socket Mode, the pinned egress client. */
import { AuthDatabaseNode } from "./auth/AuthDatabaseNode.ts";
import { featuresOf } from "@slack-mcp/core/config/schema";
import { ServerConfig } from "@slack-mcp/core/config/ServerConfig";
import { EventSourceLive, EventSourceNone } from "@slack-mcp/core/events/EventSourceLive";
import * as Effect from "effect/Effect";
import { ServicesLive } from "@slack-mcp/core/services";
import { SqlAtomicLive } from "@slack-mcp/core/storage/SqlAtomicLive";
import { SqlLive } from "./storage/SqlLive.ts";
import { EgressClientLive } from "./webhook/EgressClientLive.ts";
import * as Layer from "effect/Layer";

/** Socket Mode unless `features.socketMode` is off. */
const EventSourceNode = Layer.unwrap(
  Effect.map(Effect.service(ServerConfig), (config) =>
    featuresOf(config).socketMode ? EventSourceLive : EventSourceNone,
  ),
);

export const NodeServicesLive = ServicesLive.pipe(
  Layer.provideMerge(Layer.mergeAll(EventSourceNode, EgressClientLive, AuthDatabaseNode, SqlAtomicLive)),
  Layer.provideMerge(SqlLive),
);
