import * as Git from "@distilled.cloud/github/git";
import * as Packages from "@distilled.cloud/github/packages";
import * as Repos from "@distilled.cloud/github/repos";
import * as Users from "@distilled.cloud/github/users";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { optional, replacePrerelease, repoFromEnv } from "./github.ts";
import { commit } from "./workflow.ts";

/** Moves the `pr-<n>` tag and prerelease to the PR head commit and replaces its assets with `out/*`. */
export const publishPreview = Effect.fn("publishPreview")(function* (pr: number) {
  const target = yield* repoFromEnv;
  const tag = `pr-${pr}`;
  const sha = yield* Config.String("HEAD_SHA").pipe(Config.orElse(() => commit));
  yield* replacePrerelease(target, tag, sha, {
    name: `Preview PR #${pr} (${sha.slice(0, 7)})`,
    body: [
      `Preview build of PR #${pr} (\`${sha.slice(0, 7)}\`).`,
      "",
      `- **Image:** \`ghcr.io/${target.repository.toLowerCase()}:${tag}\``,
      `- **mise:** \`mise x github:${target.repository}@${tag} -- slack-mcp stdio\``,
    ].join("\n"),
  });
});

/** Deletes the `pr-<n>` prerelease, its tag, and its container image versions, if any. */
export const deletePreview = Effect.fn("deletePreview")(function* (pr: number) {
  const target = yield* repoFromEnv;
  const tag = `pr-${pr}`;
  const packageName = target.repo.toLowerCase();

  const release = yield* optional(Repos.getReleaseByTag({ owner: target.owner, repo: target.repo, tag }));
  if (Option.isSome(release)) {
    yield* optional(Repos.deleteRelease({ owner: target.owner, repo: target.repo, release_id: release.value.id }));
  }
  yield* optional(Git.deleteRef({ owner: target.owner, repo: target.repo, ref: `tags/${tag}` }));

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
    onSome: (list) => [...list].filter((version) => version.metadata?.container?.tags.includes(tag) ?? false),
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
  yield* Effect.logInfo(`deleted preview ${tag} (${tagged.length} image version(s))`);
});
