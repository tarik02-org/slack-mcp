import { defineConfig } from "vite-plus";
import { presets as effectPresets, strict as effectStrict } from "@effect/tsgo/oxlint-presets";

// Generic lint categories must not opt into Effect diagnostics beyond its strict preset.
const effectRules = {
  ...Object.fromEntries(
    Object.values(effectPresets).flatMap((preset) =>
      Object.keys(preset.rules ?? {}).map((name) => [name, "off"] as const),
    ),
  ),
  ...effectStrict.rules,
};

/**
 * Node's own modules stay behind Effect's platform services. List a file here where a platform
 * service ends and Node's module is the only way, with the reason.
 */
const platformSeams: ReadonlyArray<string> = [
  // `NodeHttpServer.layer` takes node:http's `createServer`; the entrypoint creates the server it listens on.
  "packages/server/src/main.ts",
  // Better Auth takes a node:sqlite DatabaseSync the runtime opens.
  "packages/server/src/auth/AuthDatabaseNode.ts",
];

const packages = ["slack", "core", "server", "worker", "cloudflare"];

const noNodeImports = {
  group: ["node:*"],
  allowTypeImports: true,
  message: "use an Effect platform service; Node's modules are imported only in the platform seams in vite.config.ts",
};

/** Only the storage module talks to the database. */
const noSql = {
  regex: "^(effect/sql(/|$)|@effect/sql-)",
  message: "only a package's src/storage touches the database; use its repositories",
};

const noRelativeIntoPackages = {
  regex: `^\\.\\.?/(\\.\\./)*(${packages.join("|")})/src(/|$)`,
  message: "import another package by its name",
};

/** The Slack client knows nothing of the server. */
const slackBoundary = {
  regex: "^@slack-mcp/(core|server|worker|cloudflare)(/|$)",
  message: "@slack-mcp/slack imports no other workspace package",
};

/** The domain knows no runtime: runtimes import it, never the other way. */
const coreBoundary = {
  regex: "^@slack-mcp/(server|worker|cloudflare)(/|$)",
  message: "@slack-mcp/core is runtime-agnostic; it imports no runtime package",
};

/** The request-scoped server is host-agnostic: hosts (Cloudflare, …) adapt it, never the other way. */
const workerBoundary = {
  regex: "^(@slack-mcp/(server|cloudflare)|alchemy|@alchemy\\.run/|@cloudflare/|@effect/platform-|@effect/sql-)",
  message: "@slack-mcp/worker runs on any fetch host; platform bindings belong to the host package",
};

/** The codegen reads the SDK's declarations; nothing at runtime may depend on the SDK. */
const noSlackSdk = {
  regex: "^(@slack/web-api|@slack/types|typescript-compiler)(/|$)",
  message: "the Slack SDK and the TypeScript compiler are codegen inputs only",
};

type ImportPattern = typeof noNodeImports | typeof noSql;
const restrictImports = (patterns: Array<ImportPattern>): ["error", { patterns: Array<ImportPattern> }] => [
  "error",
  { patterns },
];

const timers = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "queueMicrotask"];
const timerMessage = "Use Effect timers (Effect.sleep, Effect.timeout, Schedule) in a fiber that can be interrupted.";

export default defineConfig({
  run: {
    tasks: {
      // Format, lint, and type-check every package in one pass, with Effect's checker.
      lint: "pnpm --filter @slack-mcp/slack check:generated && effect-tsgo vp check",
      test: "vp test run",
    },
  },
  lint: {
    extends: [{ ...effectStrict, rules: effectRules }],
    ignorePatterns: ["**/dist/**"],
    plugins: ["typescript", "unicorn", "oxc", "import", "node", "promise"],
    options: { typeAware: true, typeCheck: true, denyWarnings: true },
    categories: { correctness: "error", suspicious: "error", perf: "error" },
    rules: {
      curly: ["error", "all"],
      "typescript/consistent-type-imports": ["error", { fixStyle: "separate-type-imports" }],
      "typescript/no-explicit-any": "error",
      "typescript/no-non-null-assertion": "error",
      "typescript/no-unnecessary-condition": "error",
      "typescript/no-floating-promises": "error",
      "typescript/switch-exhaustiveness-check": "error",
      "import/no-cycle": "error",
      "import/no-duplicates": "error",
      // `_tag` is Effect's discriminator for unions, errors, and results.
      "no-underscore-dangle": ["error", { allow: ["_tag"] }],
      // `Chat.postMessage` is Slack's Web API method; this server has no window.postMessage to guard.
      "unicorn/require-post-message-target-origin": "off",
      "no-restricted-imports": restrictImports([noNodeImports, noSql, noRelativeIntoPackages, noSlackSdk]),
      "no-restricted-globals": [
        "error",
        ...timers.map((name) => ({ name, message: timerMessage })),
        { name: "encodeURIComponent", message: "build URLs with effect/http UrlParams or Url" },
      ],
    },
    overrides: [
      {
        files: ["packages/slack/src/**"],
        rules: {
          "no-restricted-imports": restrictImports([
            noNodeImports,
            noSql,
            noRelativeIntoPackages,
            noSlackSdk,
            slackBoundary,
          ]),
        },
      },
      {
        // The generator compiles the SDK's declarations; it is the one place they are read.
        files: ["packages/slack/codegen/**"],
        rules: {
          "no-restricted-imports": restrictImports([noNodeImports, noSql, noRelativeIntoPackages, slackBoundary]),
        },
      },
      {
        files: ["packages/core/src/**"],
        rules: {
          "no-restricted-imports": restrictImports([
            noNodeImports,
            noSql,
            noRelativeIntoPackages,
            noSlackSdk,
            coreBoundary,
          ]),
        },
      },
      {
        files: ["packages/worker/src/**"],
        rules: {
          "no-restricted-imports": restrictImports([noNodeImports, noRelativeIntoPackages, noSlackSdk, workerBoundary]),
        },
      },
      {
        // Cloudflare declares its bindings (D1Database) as abstract classes; the runtime hands in instances.
        files: ["packages/worker/src/**", "packages/cloudflare/src/**"],
        rules: { "typescript/no-unsafe-class-instance-assignment": "off" },
      },
      {
        files: ["packages/*/src/storage/**"],
        rules: { "no-restricted-imports": restrictImports([noNodeImports, noRelativeIntoPackages, noSlackSdk]) },
      },
      {
        // Scripts and codegen start through NodeRuntime.runMain, never a hand-run promise.
        files: ["packages/*/codegen/**", "packages/*/scripts/**"],
        rules: {
          "no-restricted-properties": [
            "error",
            ...["runPromise", "runPromiseExit", "runSync", "runSyncExit"].map((property) => ({
              object: "Effect",
              property,
              message: "compose Effects and start process entrypoints with NodeRuntime.runMain",
            })),
          ],
        },
      },
      {
        files: [...platformSeams, "**/vite.config.ts"],
        rules: { "no-restricted-imports": "off" },
      },
    ],
  },
  fmt: { printWidth: 120, ignorePatterns: ["**/dist/**", "pnpm-lock.yaml", "packages/slack/src/web/**"] },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["packages/*/src/**/*.test.ts"],
          // State lives in layers built per test, so files can share one module graph per worker.
          isolate: false,
        },
      },
    ],
  },
});
