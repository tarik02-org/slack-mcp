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

import { Background } from "./Background.ts";
import { Subscriptions } from "./subscriptions/Subscriptions.ts";
import { DeliveryWorker } from "./webhook/DeliveryWorker.ts";

export const BackgroundForked = Layer.effect(
  Background,
  Effect.gen(function* () {
    const fibers = yield* FiberSet.make();
    return Background.of({ run: (effect) => Effect.asVoid(FiberSet.run(fibers, effect)) });
  }),
);

export const BackgroundLoops = Layer.effectDiscard(
  Effect.gen(function* () {
    const subscriptions = yield* Subscriptions;
    const delivery = yield* DeliveryWorker;
    yield* Effect.forkScoped(subscriptions.runFeeds);
    yield* subscriptions.sweep.pipe(Effect.repeat(Schedule.spaced(Duration.minutes(1))), Effect.forkScoped);
    yield* delivery.tick.pipe(Effect.repeat(Schedule.spaced(Duration.seconds(1))), Effect.forkScoped);
  }),
);
