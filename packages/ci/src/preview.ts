import * as Git from "@distilled.cloud/github/git";
import * as Packages from "@distilled.cloud/github/packages";
import * as Repos from "@distilled.cloud/github/repos";
import * as Users from "@distilled.cloud/github/users";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { optional, replacePrerelease, repoFromEnv } from "./github.ts";
import { commit, serverVersion, setOutputs } from "./workflow.ts";

const isPreviewTag = (pr: number, tag: string) => tag === `pr-${pr}` || tag.includes(`-pr.${pr}.`);

/** GitHub returns 422 ("Reference does not exist") or 404 when deleting a missing ref. */
const deleteMissingRef = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.asVoid,
    Effect.catchIf(
      (error) => error._tag === "NotFound" || error._tag === "UnprocessableEntity",
      () => Effect.void,
    ),
  );

/** Publishes a pinned `v<ver>-pr.<n>.<sha7>` prerelease for the PR head and writes `tag` and `version` outputs. */
export const publishPreview = Effect.fn("publishPreview")(function* (pr: number) {
  const target = yield* repoFromEnv;
  const sha = yield* Config.String("HEAD_SHA").pipe(Config.orElse(() => commit));
  const version = `${yield* serverVersion}-pr.${pr}.${sha.slice(0, 7)}`;
  const tag = `v${version}`;
  const image = yield* Config.String("PREVIEW_IMAGE").pipe(
    Config.withDefault(`ghcr.io/${target.repository.toLowerCase()}:pr-${pr}`),
  );
  yield* replacePrerelease(target, tag, sha, {
    name: `Preview PR #${pr} (${sha.slice(0, 7)})`,
    body: [
      `Preview build of PR #${pr} (\`${sha.slice(0, 7)}\`).`,
      "",
      `- **Image:** \`${image}\``,
      `- **mise:** \`mise x github:${target.repository}@${version} -- slack-mcp stdio\``,
    ].join("\n"),
  });
  yield* setOutputs({ tag, version });
});

/** Deletes every prerelease, tag, and container image version belonging to PR `pr`, if any. */
export const deletePreview = Effect.fn("deletePreview")(function* (pr: number) {
  const target = yield* repoFromEnv;
  const packageName = target.repo.toLowerCase();

  const releases = yield* Stream.runCollect(
    Repos.listReleases.items({ owner: target.owner, repo: target.repo, per_page: 100 }),
  );
  const matchingReleases = [...releases].filter((release) => isPreviewTag(pr, release.tag_name));
  for (const release of matchingReleases) {
    yield* optional(Repos.deleteRelease({ owner: target.owner, repo: target.repo, release_id: release.id }));
    yield* deleteMissingRef(Git.deleteRef({ owner: target.owner, repo: target.repo, ref: `tags/${release.tag_name}` }));
  }
  yield* deleteMissingRef(Git.deleteRef({ owner: target.owner, repo: target.repo, ref: `tags/pr-${pr}` }));

  const isOrg = (yield* Users.getByUsername({ username: target.owner })).type === "Organization";
  const versions = isOrg
    ? yield* optional(
        Stream.runCollect(
          Packages.getAllPackageVersionsForPackageOwnedByOrg.items({
            org: target.owner,
            package_type: "container",
            package_name: packageName,
            per_page: 100,
          }),
        ),
      )
    : yield* optional(
        Packages.getAllPackageVersionsForPackageOwnedByUser({
          username: target.owner,
          package_type: "container",
          package_name: packageName,
        }),
      );
  const tagged = Option.match(versions, {
    onNone: () => [],
    onSome: (list) =>
      [...list].filter(
        (version) =>
          version.metadata?.container?.tags.some((tag) => tag === `pr-${pr}` || tag.startsWith(`pr-${pr}-`)) ?? false,
      ),
  });
  for (const version of tagged) {
    yield* isOrg
      ? Packages.deletePackageVersionForOrg({
          org: target.owner,
          package_type: "container",
          package_name: packageName,
          package_version_id: version.id,
        })
      : Packages.deletePackageVersionForUser({
          username: target.owner,
          package_type: "container",
          package_name: packageName,
          package_version_id: version.id,
        });
  }
  yield* Effect.logInfo(
    `deleted preview pr-${pr} (${matchingReleases.length} release(s), ${tagged.length} image version(s))`,
  );
});
