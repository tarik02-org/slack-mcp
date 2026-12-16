import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { GitHub } from "./GitHub.ts";
import { assets, commit } from "./workflow.ts";

/** Moves the `pr-<n>` tag and prerelease to the PR head commit and replaces its assets with `out/*`. */
export const publishPreview = Effect.fn("publishPreview")(function* (pr: number) {
  const github = yield* GitHub;
  const tag = `pr-${pr}`;
  const sha = yield* Config.String("HEAD_SHA").pipe(Config.orElse(() => commit));
  yield* github.moveTag(tag, sha);
  const fields = {
    name: `Preview PR #${pr} (${sha.slice(0, 7)})`,
    body: [
      `Preview build of PR #${pr} (\`${sha.slice(0, 7)}\`).`,
      "",
      `- **Image:** \`ghcr.io/${github.repository.toLowerCase()}:${tag}\``,
      `- **mise:** \`mise x github:${github.repository}@${tag} -- slack-mcp stdio\``,
    ].join("\n"),
    prerelease: true,
  };
  const existing = yield* github.releaseByTag(tag);
  const release = Option.isSome(existing)
    ? yield* github.updateRelease(existing.value.id, fields)
    : yield* github.createRelease(tag, fields);
  for (const asset of release.assets) {
    yield* github.deleteAsset(asset.id);
  }
  for (const name of yield* assets) {
    yield* github.uploadAsset(release.id, `out/${name}`, name);
  }
});

/** Deletes the `pr-<n>` prerelease, its tag, and its container image versions, if any. */
export const deletePreview = Effect.fn("deletePreview")(function* (pr: number) {
  const github = yield* GitHub;
  const tag = `pr-${pr}`;
  const release = yield* github.releaseByTag(tag);
  if (Option.isSome(release)) {
    yield* github.deleteRelease(release.value.id);
  }
  yield* github.deleteTag(tag);
  const versions = yield* github.containerVersions;
  const tagged = versions.filter((version) => version.metadata.container.tags.includes(tag));
  for (const version of tagged) {
    yield* github.deleteContainerVersion(version.id);
  }
  yield* Effect.logInfo(`deleted preview ${tag} (${tagged.length} image version(s))`);
});
