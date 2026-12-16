import * as GitHubCredentials from "@distilled.cloud/github/Credentials";
import * as Git from "@distilled.cloud/github/git";
import * as Packages from "@distilled.cloud/github/packages";
import * as Repos from "@distilled.cloud/github/repos";
import * as Users from "@distilled.cloud/github/users";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

import { GitHub, GitHubError } from "./GitHub.ts";
import type { ContainerVersion, Release, ReleaseFields } from "./GitHub.ts";

/** Maps any `@distilled.cloud/github` or HTTP error into `GitHubError`. */
const failAs =
  (operation: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.mapError(effect, (cause) => new GitHubError({ message: `GitHub: ${operation} failed`, cause }));

/** `Option.none()` when GitHub answers `NotFound`. */
const optional = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => error._tag === "NotFound",
      () => Effect.succeedNone,
    ),
  );

const toRelease = (release: Repos.Release): Release => ({
  id: release.id,
  tag_name: release.tag_name,
  assets: release.assets.map((asset) => ({ id: asset.id, name: asset.name })),
});

const toContainerVersion = (version: Packages.PackageVersion): ContainerVersion => ({
  id: version.id,
  metadata: { container: { tags: version.metadata?.container?.tags ?? [] } },
});

export const makeGitHub = Effect.fn("makeGitHub")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const http = yield* HttpClient.HttpClient;
  const credentials = yield* GitHubCredentials.Credentials;
  const repository = yield* Config.String("GITHUB_REPOSITORY");
  const [owner = "", repo = ""] = repository.split("/");
  const packageName = repo.toLowerCase();

  const provide = <A, E>(effect: Effect.Effect<A, E, GitHubCredentials.Credentials | HttpClient.HttpClient>) =>
    effect.pipe(
      Effect.provideService(GitHubCredentials.Credentials, credentials),
      Effect.provideService(HttpClient.HttpClient, http),
    );

  const isOrg = yield* provide(Users.getByUsername({ username: owner })).pipe(
    Effect.map((user) => user.type === "Organization"),
    failAs(`reading owner ${owner}`),
    Effect.cached,
  );

  const tag = (name: string) =>
    provide(Git.getRef({ owner, repo, ref: `tags/${name}` })).pipe(
      Effect.map((ref) => ref.object.sha),
      optional,
      failAs(`reading tag ${name}`),
    );

  const createTag = (name: string, sha: string) =>
    provide(Git.createRef({ owner, repo, ref: `refs/tags/${name}`, sha })).pipe(
      Effect.asVoid,
      failAs(`creating tag ${name}`),
    );

  const moveTag = Effect.fn("GitHub.moveTag")(function* (name: string, sha: string) {
    if (Option.isNone(yield* tag(name))) {
      yield* createTag(name, sha);
    } else {
      yield* provide(Git.updateRef({ owner, repo, ref: `tags/${name}`, sha, force: true })).pipe(
        Effect.asVoid,
        failAs(`moving tag ${name}`),
      );
    }
  });

  const deleteTag = (name: string) =>
    provide(Git.deleteRef({ owner, repo, ref: `tags/${name}` })).pipe(
      optional,
      Effect.asVoid,
      failAs(`deleting tag ${name}`),
    );

  const releaseByTag = (name: string) =>
    provide(Repos.getReleaseByTag({ owner, repo, tag: name })).pipe(
      Effect.map(toRelease),
      optional,
      failAs(`reading release ${name}`),
    );

  const createRelease = (name: string, fields: ReleaseFields) =>
    provide(Repos.createRelease({ owner, repo, tag_name: name, ...fields })).pipe(
      Effect.map(toRelease),
      failAs(`creating release ${name}`),
    );

  const updateRelease = (id: number, fields: ReleaseFields) =>
    provide(Repos.updateRelease({ owner, repo, release_id: id, ...fields })).pipe(
      Effect.map(toRelease),
      failAs(`updating release ${id}`),
    );

  const deleteRelease = (id: number) =>
    provide(Repos.deleteRelease({ owner, repo, release_id: id })).pipe(
      optional,
      Effect.asVoid,
      failAs(`deleting release ${id}`),
    );

  const deleteAsset = (id: number) =>
    provide(Repos.deleteReleaseAsset({ owner, repo, asset_id: id })).pipe(
      Effect.asVoid,
      failAs(`deleting asset ${id}`),
    );

  // `@distilled.cloud/github`'s `Repos.uploadReleaseAsset` targets `apiBaseUrl` without a binary body;
  // binary asset uploads go directly to `uploads.github.com` using the same resolved credentials.
  const uploadAsset = Effect.fn("GitHub.uploadAsset")(function* (release: number, file: string, name: string) {
    const creds = yield* credentials.pipe(failAs("resolving GitHub credentials"));
    const uploadsUrl = creds.apiBaseUrl.replace("://api.", "://uploads.");
    const request = yield* HttpClientRequest.post(
      `${uploadsUrl}/repos/${owner}/${repo}/releases/${release}/assets`,
    ).pipe(
      HttpClientRequest.setUrlParam("name", name),
      HttpClientRequest.bearerToken(Redacted.value(creds.token)),
      HttpClientRequest.acceptJson,
      HttpClientRequest.setHeader("x-github-api-version", "2022-11-28"),
      HttpClientRequest.setHeader("user-agent", creds.userAgent),
      HttpClientRequest.bodyFile(file, { contentType: "application/octet-stream" }),
      Effect.provideService(FileSystem.FileSystem, fs),
      failAs(`reading ${file}`),
    );
    yield* http
      .pipe(HttpClient.filterStatusOk)
      .execute(request)
      .pipe(Effect.asVoid, failAs(`uploading ${name}`));
  });

  const containerVersions = Effect.gen(function* () {
    const list = (yield* isOrg)
      ? yield* provide(
          Stream.runCollect(
            Packages.getAllPackageVersionsForPackageOwnedByOrg.items({
              org: owner,
              package_type: "container",
              package_name: packageName,
              per_page: 100,
            }),
          ),
        ).pipe(optional, failAs("listing container versions"))
      : yield* provide(
          Packages.getAllPackageVersionsForPackageOwnedByUser({
            username: owner,
            package_type: "container",
            package_name: packageName,
          }),
        ).pipe(optional, failAs("listing container versions"));
    return Option.match(list, {
      onNone: (): ReadonlyArray<ContainerVersion> => [],
      onSome: (versions) => [...versions].map(toContainerVersion),
    });
  });

  const deleteContainerVersion = Effect.fn("GitHub.deleteContainerVersion")(function* (id: number) {
    const call = (yield* isOrg)
      ? Packages.deletePackageVersionForOrg({
          org: owner,
          package_type: "container",
          package_name: packageName,
          package_version_id: id,
        })
      : Packages.deletePackageVersionForUser({
          username: owner,
          package_type: "container",
          package_name: packageName,
          package_version_id: id,
        });
    yield* provide(call).pipe(Effect.asVoid, failAs(`deleting container version ${id}`));
  });

  return GitHub.of({
    repository,
    tag,
    createTag,
    moveTag,
    deleteTag,
    releaseByTag,
    createRelease,
    updateRelease,
    deleteRelease,
    deleteAsset,
    uploadAsset,
    containerVersions,
    deleteContainerVersion,
  });
});

export const GitHubLive = Layer.effect(GitHub, makeGitHub());
