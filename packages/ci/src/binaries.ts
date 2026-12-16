import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

export class PackExeError extends Schema.TaggedError<PackExeError, { readonly brand: unique symbol }>()(
  "PackExeError",
  { message: Schema.String },
) {}

const presets: Readonly<Record<string, ReadonlyArray<string>>> = {
  linux: ["linux-x64", "linux-arm64"],
  macos: ["darwin-arm64", "darwin-x64"],
  all: ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"],
};

const knownTargets = new Set(["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64", "win-x64", "win-arm64"]);

/** Expands presets (`linux`, `macos`, `all`) and comma-separated `<os>-<arch>` targets. */
const resolveTargets = (spec: string) =>
  Effect.gen(function* () {
    const resolved: Array<string> = [];
    for (const part of spec
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "")) {
      const preset = presets[part];
      if (preset !== undefined) {
        resolved.push(...preset);
      } else if (knownTargets.has(part)) {
        resolved.push(part);
      } else {
        return yield* new PackExeError({
          message: `unknown SEA target "${part}" (use linux, macos, all, or ${[...knownTargets].join(", ")})`,
        });
      }
    }
    const unique = [...new Set(resolved)];
    if (unique.length === 0) {
      return yield* new PackExeError({ message: "no SEA targets specified" });
    }
    return unique;
  });

/** Packs single-executable binaries for one or more targets through `@slack-mcp/server`'s `vp pack`. */
export const packExe = Effect.fn("packExe")(function* (spec: string) {
  const targets = yield* resolveTargets(spec);
  // Effect 4 marks `effect/process` unstable; it is the Effect platform API for spawning subprocesses.
  // oxlint-disable-next-line effecttsgo/unstable-api-usage
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // oxlint-disable-next-line effecttsgo/unstable-api-usage
  const command = ChildProcess.make("pnpm", ["--filter", "@slack-mcp/server", "exec", "vp", "pack", "-d", "dist/exe"], {
    env: { SEA_TARGETS: targets.join(",") },
    extendEnv: true,
    stdout: "inherit",
    stderr: "inherit",
  });
  yield* Effect.filterOrFail(
    spawner.exitCode(command),
    (code) => code === 0,
    (code) => new PackExeError({ message: `vp pack exited with status ${code}` }),
  );
});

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
