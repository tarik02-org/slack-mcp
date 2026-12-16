/**
 * Slack MCP on Cloudflare Workers, as an Alchemy Worker: `@slack-mcp/worker` on a D1 database (the
 * Effect SQL client and Better Auth), with cron every minute and `waitUntil` for work after a
 * response. The services are built on the isolate's first event and kept for its lifetime.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as SQL from "@alchemy.run/cloudflare/D1/SQL";
import { AuthDatabase } from "@slack-mcp/core/auth/AuthDatabase";
import { Background } from "@slack-mcp/core/Background";
import { ServerConfigFromText, referencedVariables } from "@slack-mcp/worker/config";
import { fetchClientMetadataResource } from "@slack-mcp/worker/fetchClientMetadataResource";
import { MigrationsLive } from "@slack-mcp/worker/storage/migrate";
import { deliverDue, scheduled, WorkerRoutesLive, WorkerServicesLive } from "@slack-mcp/worker/WorkerLive";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import { SqlAtomicD1 } from "./storage/SqlAtomicD1.ts";

export const Database = Cloudflare.D1.Database("Database");

export default Cloudflare.Worker(
  "SlackMcp",
  // Better Auth uses AsyncLocalStorage.
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const configText = yield* Config.String("SLACK_MCP_CONFIG");
    // Binds exactly the variables and secrets the configuration reads with `!env`.
    for (const variable of referencedVariables(configText)) {
      yield* variable.optional ? Config.option(Config.Redacted(variable.name)) : Config.Redacted(variable.name);
    }
    const d1 = yield* Cloudflare.D1.QueryDatabase(Database);

    const Platform = Layer.mergeAll(
      SqlAtomicD1,
      MigrationsLive,
      Layer.effect(
        AuthDatabase,
        Effect.map(d1.raw, (database) => AuthDatabase.of({ database, fetchClientMetadataResource })),
      ),
    ).pipe(Layer.provideMerge(SQL.D1Layer(d1)), Layer.provideMerge(ServerConfigFromText(configText)));

    const Services = WorkerServicesLive.pipe(Layer.provideMerge(Platform));
    // Built on the first event, never at deploy; workerd has no isolate teardown, so the scope stays open.
    const isolate = yield* Scope.make();
    const services = yield* Effect.cached(Layer.buildWithScope(Services, isolate).pipe(Effect.orDie));
    const handler = yield* Effect.cached(
      Effect.flatMap(services, (context) =>
        HttpRouter.toHttpEffect(WorkerRoutesLive).pipe(Effect.provide(context), Scope.provide(isolate)),
      ).pipe(Effect.orDie),
    );
    const inIsolate = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof Services>>) =>
      Effect.flatMap(services, (context) => Effect.provide(effect, context));

    yield* Cloudflare.Workers.cron("* * * * *", () => inIsolate(scheduled));

    return {
      fetch: Effect.gen(function* () {
        const http = yield* handler;
        const runtime = yield* RuntimeContext;
        const background = Background.of({
          run: (effect) =>
            Cloudflare.waitUntil(Effect.andThen(effect, inIsolate(deliverDue))).pipe(
              Effect.provideService(RuntimeContext, runtime),
            ),
        });
        const response = yield* http.pipe(
          Effect.provideService(Background, background),
          Effect.provide(yield* services),
          // The outermost boundary: whatever the app did not answer is logged once and becomes a 500.
          Effect.catchCause((cause) =>
            Effect.as(Effect.logError("request failed", cause), HttpServerResponse.empty({ status: 500 })),
          ),
        );
        if ((yield* HttpServerRequest.HttpServerRequest).method === "POST") {
          // A tool call may have queued a webhook delivery (a test event, an ended subscription).
          yield* Cloudflare.waitUntil(inIsolate(deliverDue));
        }
        return response;
      }),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Cloudflare.D1.QueryDatabaseBinding, Cloudflare.Workers.CronEventSourceLive))),
);
