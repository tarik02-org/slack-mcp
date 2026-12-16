import * as GitHubCredentials from "@distilled.cloud/github/Credentials";
import * as Git from "@distilled.cloud/github/git";
import * as Protocol from "@distilled.cloud/github/Protocol";
import * as Repos from "@distilled.cloud/github/repos";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { assets } from "./workflow.ts";

export interface RepoTarget {
  readonly repository: string;
  readonly owner: string;
  readonly repo: string;
}

export const repoFromEnv: Effect.Effect<RepoTarget, Config.ConfigError> = Effect.map(
  Config.String("GITHUB_REPOSITORY"),
  (repository) => {
    const [owner = "", repo = ""] = repository.split("/");
    return { repository, owner, repo };
  },
);

/** `Option.none()` when GitHub answers `NotFound`. */
export const optional = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => error._tag === "NotFound",
      () => Effect.succeedNone,
    ),
  );

/** Points tag `name` at `sha`, creating it or force-updating it. */
export const moveTag = Effect.fn("moveTag")(function* (target: RepoTarget, name: string, sha: string) {
  const existing = yield* optional(Git.getRef({ owner: target.owner, repo: target.repo, ref: `tags/${name}` }));
  if (Option.isNone(existing)) {
    yield* Git.createRef({ owner: target.owner, repo: target.repo, ref: `refs/tags/${name}`, sha });
  } else {
    yield* Git.updateRef({ owner: target.owner, repo: target.repo, ref: `tags/${name}`, sha, force: true });
  }
});

/**
 * Binary release asset upload: `@distilled.cloud/github`'s `Repos.uploadReleaseAsset` targets
 * `apiBaseUrl` without a binary body, so this streams the file to `uploads.github.com`.
 */
export const uploadAsset = Effect.fn("uploadAsset")(function* (
  target: RepoTarget,
  releaseId: number,
  file: string,
  name: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const http = yield* HttpClient.HttpClient;
  const creds = yield* yield* GitHubCredentials.Credentials;
  const uploadsUrl = creds.apiBaseUrl.replace("://api.", "://uploads.");
  const contentType = name.endsWith(".tar.gz")
    ? "application/gzip"
    : name.endsWith(".zip")
      ? "application/zip"
      : "application/octet-stream";
  const request = yield* HttpClientRequest.post(
    `${uploadsUrl}/repos/${target.owner}/${target.repo}/releases/${releaseId}/assets`,
  ).pipe(
    HttpClientRequest.setUrlParam("name", name),
    HttpClientRequest.bearerToken(Redacted.value(creds.token)),
    HttpClientRequest.acceptJson,
    HttpClientRequest.setHeader("x-github-api-version", Protocol.API_VERSION),
    HttpClientRequest.setHeader("user-agent", creds.userAgent),
    HttpClientRequest.bodyFile(file, { contentType }),
    Effect.provideService(FileSystem.FileSystem, fs),
  );
  yield* http.pipe(HttpClient.filterStatusOk).execute(request);
});

/** Moves `tag` to `sha`, creates or updates its prerelease, and replaces its assets with `out/*`. */
export const replacePrerelease = Effect.fn("replacePrerelease")(function* (
  target: RepoTarget,
  tag: string,
  sha: string,
  fields: { readonly name: string; readonly body: string },
) {
  yield* moveTag(target, tag, sha);
  const existing = yield* optional(Repos.getReleaseByTag({ owner: target.owner, repo: target.repo, tag }));
  const release = Option.isSome(existing)
    ? yield* Repos.updateRelease({
        owner: target.owner,
        repo: target.repo,
        release_id: existing.value.id,
        ...fields,
        prerelease: true,
      })
    : yield* Repos.createRelease({
        owner: target.owner,
        repo: target.repo,
        tag_name: tag,
        ...fields,
        prerelease: true,
      });
  for (const asset of release.assets) {
    yield* Repos.deleteReleaseAsset({ owner: target.owner, repo: target.repo, asset_id: asset.id });
  }
  for (const name of yield* assets) {
    yield* uploadAsset(target, release.id, `out/${name}`, name);
  }
});
