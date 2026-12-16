/**
 * The long-lived process's background work: `Background` forks into the server's scope, and the
 * loops run on schedules (Socket Mode feeds, webhook delivery every second, the subscription sweep
 * every minute).
 */
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

import { Background } from "@slack-mcp/core/Background";
import { featuresOf } from "@slack-mcp/core/config/schema";
import { ServerConfig } from "@slack-mcp/core/config/ServerConfig";
import { Subscriptions } from "@slack-mcp/core/subscriptions/Subscriptions";
import { DeliveryWorker } from "@slack-mcp/core/webhook/DeliveryWorker";

export const makeBackgroundForked = Effect.fn("makeBackgroundForked")(function* () {
  const fibers = yield* FiberSet.make();

  const run = Effect.fn("Background.run")(function* (effect: Effect.Effect<void>) {
    yield* FiberSet.run(fibers, effect);
  });

  return Background.of({ run });
});

export const BackgroundForked = Layer.effect(Background, makeBackgroundForked());

export const BackgroundLoops = Layer.effectDiscard(
  Effect.gen(function* () {
    const features = featuresOf(yield* ServerConfig);
    const subscriptions = yield* Subscriptions;
    const delivery = yield* DeliveryWorker;
    if (features.subscriptions) {
      yield* Effect.forkScoped(subscriptions.runFeeds);
      yield* subscriptions.sweep.pipe(Effect.repeat(Schedule.spaced(Duration.minutes(1))), Effect.forkScoped);
    }
    if (features.webhooks) {
      yield* delivery.tick.pipe(Effect.repeat(Schedule.spaced(Duration.seconds(1))), Effect.forkScoped);
    }
  }),
);
