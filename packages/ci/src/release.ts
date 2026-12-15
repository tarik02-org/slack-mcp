import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import { GitHub, GitHubError } from "./GitHub.ts";
import { assets, commit, serverVersion, setOutputs } from "./workflow.ts";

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

/** After a version PR merges: tags `vX.Y.Z` once and tells the workflow whether it released. */
export const tagRelease = Effect.gen(function* () {
  const github = yield* GitHub;
  const version = yield* serverVersion;
  // 0.0.0 is the unreleased starting point; the first changeset makes the first release.
  if (version === "0.0.0" || Option.isSome(yield* github.tag(`v${version}`))) {
    yield* setOutputs({ released: "false" });
  } else {
    yield* github.createTag(`v${version}`, yield* commit);
    yield* setOutputs({ released: "true", version });
  }
});

/** The GitHub Release of `vX.Y.Z`: its changelog section, and `out/*` as assets. */
export const publishRelease = Effect.fn("publishRelease")(function* (version: string) {
  const github = yield* GitHub;
  const fs = yield* FileSystem.FileSystem;
  const tag = `v${version}`;
  yield* Effect.filterOrFail(
    github.tag(tag),
    Option.isSome,
    () => new GitHubError({ message: `tag ${tag} does not exist` }),
  );
  const changelog = yield* fs.readFileString("packages/server/CHANGELOG.md");
  const release = yield* github.createRelease(tag, {
    name: tag,
    body: changelogSection(changelog, version) ?? `Release ${version}`,
    prerelease: false,
  });
  for (const name of yield* assets) {
    yield* github.uploadAsset(release.id, `out/${name}`, name);
  }
});
