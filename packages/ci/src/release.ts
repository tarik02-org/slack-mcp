import * as Git from "@distilled.cloud/github/git";
import * as Repos from "@distilled.cloud/github/repos";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

import { optional, repoFromEnv, uploadAsset } from "./github.ts";
import { assets, commit, serverVersion, setOutputs } from "./workflow.ts";

export class ReleaseError extends Schema.TaggedError<ReleaseError, { readonly brand: unique symbol }>()(
  "ReleaseError",
  { message: Schema.String },
) {}

/** The lines under `## <version>` in a changesets CHANGELOG, up to the next `## `. */
export const changelogSection = (changelog: string, version: string) => {
  const lines = changelog.split("\n");
  const start = lines.indexOf(`## ${version}`);
  if (start === -1) {
    return undefined;
  }
  const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  const section = lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim();
  return section === "" ? undefined : section;
};

const ChangesetStatus = Schema.Struct({
  releases: Schema.Array(Schema.Struct({ name: Schema.String, newVersion: Schema.String })),
});
const decodeChangesetStatus = Schema.decodeUnknownEffect(Schema.fromJsonString(ChangesetStatus));

/** Computes `release: <version>` from pending changesets for the version PR title and commit message. */
export const releaseTitle = Effect.scoped(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    // Effect 4 marks `effect/process` unstable; it is the Effect platform API for spawning subprocesses.
    // oxlint-disable-next-line effecttsgo/unstable-api-usage
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "slack-mcp-changeset-" });
    const file = path.join(dir, "status.json");
    // oxlint-disable-next-line effecttsgo/unstable-api-usage
    const command = ChildProcess.make("pnpm", ["changeset", "status", `--output=${file}`], {
      stdout: "inherit",
      stderr: "inherit",
    });
    const code = yield* spawner.exitCode(command);
    if (code !== 0 || !(yield* fs.exists(file))) {
      yield* setOutputs({ title: "release: version packages" });
      return;
    }
    const status = yield* decodeChangesetStatus(yield* fs.readFileString(file));
    const next = status.releases.find((release) => release.name === "@slack-mcp/server");
    const title = next === undefined ? "release: version packages" : `release: ${next.newVersion}`;
    yield* setOutputs({ title });
  }),
);

/** After a version PR merges: tags `vX.Y.Z` once and tells the workflow whether it released. */
export const tagRelease = Effect.gen(function* () {
  const target = yield* repoFromEnv;
  const version = yield* serverVersion;
  const existing = yield* optional(Git.getRef({ owner: target.owner, repo: target.repo, ref: `tags/v${version}` }));
  // 0.0.0 is the unreleased starting point; the first changeset makes the first release.
  if (version === "0.0.0" || Option.isSome(existing)) {
    yield* setOutputs({ released: "false" });
  } else {
    yield* Git.createRef({ owner: target.owner, repo: target.repo, ref: `refs/tags/v${version}`, sha: yield* commit });
    yield* setOutputs({ released: "true", version });
  }
});

/** The GitHub Release of `vX.Y.Z`: its changelog section, and `out/*` as assets. */
export const publishRelease = Effect.fn("publishRelease")(function* (version: string) {
  const target = yield* repoFromEnv;
  const fs = yield* FileSystem.FileSystem;
  const tag = `v${version}`;
  yield* Effect.filterOrFail(
    optional(Git.getRef({ owner: target.owner, repo: target.repo, ref: `tags/${tag}` })),
    Option.isSome,
    () => new ReleaseError({ message: `tag ${tag} does not exist` }),
  );
  const changelog = yield* fs.readFileString("packages/server/CHANGELOG.md");
  const release = yield* Repos.createRelease({
    owner: target.owner,
    repo: target.repo,
    tag_name: tag,
    name: tag,
    body: changelogSection(changelog, version) ?? `Release ${version}`,
    prerelease: false,
  });
  for (const name of yield* assets) {
    yield* uploadAsset(target, release.id, `out/${name}`, name);
  }
});
