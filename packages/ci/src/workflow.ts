/** Reading the workspace and answering the workflow: step outputs, the server's version, the checked-out commit. */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

const decodePackageJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ version: Schema.String })));

/** The version both packages share (changesets bumps them together). */
export const serverVersion = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return (yield* decodePackageJson(yield* fs.readFileString("packages/server/package.json"))).version;
});

/** The commit the workflow runs for. */
export const commit = Config.String("GITHUB_SHA");

/** Appends `name=value` lines to the step's `$GITHUB_OUTPUT`. */
export const setOutputs = Effect.fn("Workflow.setOutputs")(function* (outputs: Readonly<Record<string, string>>) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* Config.String("GITHUB_OUTPUT");
  const lines = Object.entries(outputs).map(([name, value]) => `${name}=${value}\n`);
  yield* fs.writeFileString(file, lines.join(""), { flag: "a" });
  yield* Effect.logInfo(lines.join("").trim());
});

/** Every file in `out/`, the assets a release carries. */
export const assets = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return (yield* fs.readDirectory("out")).toSorted();
});
