import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { flow } from "effect/Function";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { ContainerVersion, GitHub, GitHubError, Release } from "./GitHub.ts";
import type { ReleaseFields } from "./GitHub.ts";

const Ref = Schema.Struct({ object: Schema.Struct({ sha: Schema.String }) });
const Owner = Schema.Struct({ type: Schema.String });

const decodeRef = HttpClientResponse.schemaBodyJson(Ref);
const decodeRelease = HttpClientResponse.schemaBodyJson(Release);
const decodeOwner = HttpClientResponse.schemaBodyJson(Owner);
const decodeVersions = HttpClientResponse.schemaBodyJson(Schema.Array(ContainerVersion));

const perPage = 100;

type Failure = HttpClientError.HttpClientError | Schema.SchemaError | PlatformError.PlatformError;

/** Any failure of `operation` as a `GitHubError`, keeping the status GitHub answered. */
const failure =
  (operation: string) =>
  <A, R>(effect: Effect.Effect<A, Failure, R>) =>
    Effect.mapError(effect, (error) => {
      const status =
        error._tag === "HttpClientError" && error.reason._tag === "StatusCodeError"
          ? error.reason.response.status
          : undefined;
      return status === undefined
        ? new GitHubError({ message: `GitHub: ${operation} failed`, cause: error })
        : new GitHubError({ message: `GitHub: ${operation} failed (${status})`, status, cause: error });
    });

/** `Option.none()` when GitHub answers 404. */
const optional = <A, R>(effect: Effect.Effect<A, GitHubError, R>) =>
  effect.pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => error.status === 404,
      () => Effect.succeedNone,
    ),
  );

const json = (body: unknown) => ({ body: HttpBody.jsonUnsafe(body) });

export const makeGitHub = Effect.fn("makeGitHub")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const token = yield* Config.Redacted("GITHUB_TOKEN");
  const repository = yield* Config.String("GITHUB_REPOSITORY");
  const apiUrl = yield* Config.String("GITHUB_API_URL").pipe(Config.withDefault("https://api.github.com"));
  const uploadsUrl = apiUrl.replace("://api.", "://uploads.");

  const authed = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest(
      flow(
        HttpClientRequest.bearerToken(Redacted.value(token)),
        HttpClientRequest.acceptJson,
        HttpClientRequest.setHeader("x-github-api-version", "2022-11-28"),
        // GitHub refuses requests without a User-Agent.
        HttpClientRequest.setHeader("user-agent", "slack-mcp-ci"),
      ),
    ),
    HttpClient.filterStatusOk,
  );
  const api = authed.pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl(apiUrl)));
  const repo = `/repos/${repository}`;

  const tag = (name: string) =>
    api.get(`${repo}/git/ref/tags/${name}`).pipe(
      Effect.flatMap(decodeRef),
      Effect.map((ref) => ref.object.sha),
      failure(`reading tag ${name}`),
      optional,
    );

  const createTag = (name: string, sha: string) =>
    api
      .post(`${repo}/git/refs`, json({ ref: `refs/tags/${name}`, sha }))
      .pipe(Effect.asVoid, failure(`creating tag ${name}`));

  const moveTag = Effect.fn("GitHub.moveTag")(function* (name: string, sha: string) {
    if (Option.isNone(yield* tag(name))) {
      yield* createTag(name, sha);
    } else {
      yield* api.patch(`${repo}/git/refs/tags/${name}`, json({ sha, force: true })).pipe(failure(`moving tag ${name}`));
    }
  });

  const deleteTag = (name: string) =>
    api
      .del(`${repo}/git/refs/tags/${name}`)
      .pipe(Effect.asVoid, failure(`deleting tag ${name}`), optional, Effect.asVoid);

  const releaseByTag = (name: string) =>
    api
      .get(`${repo}/releases/tags/${name}`)
      .pipe(Effect.flatMap(decodeRelease), failure(`reading release ${name}`), optional);

  const createRelease = (name: string, fields: ReleaseFields) =>
    api
      .post(`${repo}/releases`, json({ tag_name: name, ...fields }))
      .pipe(Effect.flatMap(decodeRelease), failure(`creating release ${name}`));

  const updateRelease = (id: number, fields: ReleaseFields) =>
    api
      .patch(`${repo}/releases/${id}`, json(fields))
      .pipe(Effect.flatMap(decodeRelease), failure(`updating release ${id}`));

  const deleteRelease = (id: number) =>
    api.del(`${repo}/releases/${id}`).pipe(Effect.asVoid, failure(`deleting release ${id}`), optional, Effect.asVoid);

  const deleteAsset = (id: number) =>
    api.del(`${repo}/releases/assets/${id}`).pipe(Effect.asVoid, failure(`deleting asset ${id}`));

  const uploadAsset = (release: number, file: string, name: string) =>
    HttpClientRequest.post(`${uploadsUrl}${repo}/releases/${release}/assets`).pipe(
      HttpClientRequest.setUrlParam("name", name),
      HttpClientRequest.bodyFile(file, { contentType: "application/octet-stream" }),
      Effect.flatMap(authed.execute),
      Effect.asVoid,
      Effect.provideService(FileSystem.FileSystem, fs),
      failure(`uploading ${name}`),
    );

  const [owner = "", repositoryName = ""] = repository.split("/");
  const packageRoot = yield* api.get(`/users/${owner}`).pipe(
    Effect.flatMap(decodeOwner),
    Effect.map(
      (kind) =>
        `/${kind.type === "Organization" ? "orgs" : "users"}/${owner}/packages/container/${repositoryName.toLowerCase()}`,
    ),
    failure(`reading the owner ${owner}`),
    Effect.cached,
  );

  const containerVersions = Effect.gen(function* () {
    const root = yield* packageRoot;
    const versions: Array<ContainerVersion> = [];
    for (let page = 1; ; page += 1) {
      const batch = yield* api
        .get(`${root}/versions`, { urlParams: { per_page: perPage, page } })
        .pipe(Effect.flatMap(decodeVersions), failure("listing container versions"));
      versions.push(...batch);
      if (batch.length < perPage) {
        return versions;
      }
    }
  }).pipe(optional, Effect.map(Option.getOrElse((): ReadonlyArray<ContainerVersion> => [])));

  const deleteContainerVersion = (id: number) =>
    packageRoot.pipe(
      Effect.flatMap((root) => api.del(`${root}/versions/${id}`).pipe(failure(`deleting container version ${id}`))),
      Effect.asVoid,
    );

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
