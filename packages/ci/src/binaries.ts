import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

/**
 * Copies the bundle and the built binaries into `out/`, named for the release. Cross-built binaries
 * are `server-<platform>-<arch>`; a native build is `server`, named for this host.
 */
export const collectBinaries = Effect.fn("collectBinaries")(function* (label: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory("out", { recursive: true });
  if (yield* fs.exists("packages/server/dist/server.mjs")) {
    yield* fs.copyFile("packages/server/dist/server.mjs", `out/slack-mcp-${label}.mjs`);
  }
  const built = (yield* fs.exists("packages/server/build")) ? yield* fs.readDirectory("packages/server/build") : [];
  for (const name of built.filter((entry) => entry === "server" || entry.startsWith("server-"))) {
    const target = name === "server" ? `${process.platform}-${process.arch}` : name.slice("server-".length);
    yield* fs.copyFile(`packages/server/build/${name}`, `out/slack-mcp-${label}-${target}`);
  }
  yield* Effect.logInfo(`out/: ${(yield* fs.readDirectory("out")).toSorted().join(", ")}`);
});
