import { describe, expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { parseConfig } from "./load.ts";

const environment = Layer.mergeAll(
  ConfigProvider.layer(ConfigProvider.fromEnvRecord({ SECRET: "s" })),
  FileSystem.layerNoop({}),
);

const config = (events: string, features: string) => `
server: { publicUrl: "https://slack-mcp.example.com" }
apps:
  - { id: A1, name: App, clientId: "1.2", clientSecret: !env SECRET, userScopes: [], events: ${events} }
${features}
`;

const load = (events: string, features: string) =>
  parseConfig(config(events, features), "config.yaml").pipe(
    Effect.as("loaded"),
    Effect.catchTag("ConfigInvalid", (error) => Effect.succeed(error.message)),
  );

describe("features", () => {
  it.effect("are all on without a features section, so any event transport loads", () =>
    Effect.gen(function* () {
      expect(yield* load("{ _tag: SocketMode, appToken: !env SECRET }", "")).toBe("loaded");
    }).pipe(Effect.provide(environment)),
  );

  it.effect("refuse an app with events when subscriptions are off, and accept one without", () =>
    Effect.gen(function* () {
      expect(yield* load("{ _tag: Http, signingSecret: !env SECRET }", "features: { subscriptions: false }")).toBe(
        "config.yaml: apps[A1].events needs features.subscriptions",
      );
      expect(yield* load("{ _tag: None }", "features: { subscriptions: false }")).toBe("loaded");
    }).pipe(Effect.provide(environment)),
  );

  it.effect("refuse a Socket Mode app when Socket Mode is off, and accept an HTTP-events one", () =>
    Effect.gen(function* () {
      expect(yield* load("{ _tag: SocketMode, appToken: !env SECRET }", "features: { socketMode: false }")).toBe(
        "config.yaml: apps[A1].events is Socket Mode, but features.socketMode is off",
      );
      expect(yield* load("{ _tag: Http, signingSecret: !env SECRET }", "features: { socketMode: false }")).toBe(
        "loaded",
      );
    }).pipe(Effect.provide(environment)),
  );
});
