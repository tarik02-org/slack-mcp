import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export class GitHubError extends Schema.TaggedError<GitHubError, { readonly brand: unique symbol }>()("GitHubError", {
  message: Schema.String,
  status: Schema.optionalKey(Schema.Finite),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export const Asset = Schema.Struct({ id: Schema.Finite, name: Schema.String });

export const Release = Schema.Struct({ id: Schema.Finite, tag_name: Schema.String, assets: Schema.Array(Asset) });
export type Release = typeof Release.Type;

export const ContainerVersion = Schema.Struct({
  id: Schema.Finite,
  metadata: Schema.Struct({ container: Schema.Struct({ tags: Schema.Array(Schema.String) }) }),
});
export type ContainerVersion = typeof ContainerVersion.Type;

export interface ReleaseFields {
  readonly name: string;
  readonly body: string;
  readonly prerelease: boolean;
}

/** The GitHub REST calls the workflows need, against `GITHUB_REPOSITORY` with `GITHUB_TOKEN`. */
export class GitHub extends Context.Service<
  GitHub,
  {
    readonly repository: string;
    /** The commit a tag points at, if the tag exists. */
    readonly tag: (name: string) => Effect.Effect<Option.Option<string>, GitHubError>;
    readonly createTag: (name: string, sha: string) => Effect.Effect<void, GitHubError>;
    /** Points `name` at `sha`, creating it or moving it (force). */
    readonly moveTag: (name: string, sha: string) => Effect.Effect<void, GitHubError>;
    readonly deleteTag: (name: string) => Effect.Effect<void, GitHubError>;
    readonly releaseByTag: (tag: string) => Effect.Effect<Option.Option<Release>, GitHubError>;
    readonly createRelease: (tag: string, fields: ReleaseFields) => Effect.Effect<Release, GitHubError>;
    readonly updateRelease: (id: number, fields: ReleaseFields) => Effect.Effect<Release, GitHubError>;
    readonly deleteRelease: (id: number) => Effect.Effect<void, GitHubError>;
    readonly deleteAsset: (id: number) => Effect.Effect<void, GitHubError>;
    readonly uploadAsset: (release: number, file: string, name: string) => Effect.Effect<void, GitHubError>;
    /** Versions of the repository's container package; none when the package does not exist. */
    readonly containerVersions: Effect.Effect<ReadonlyArray<ContainerVersion>, GitHubError>;
    readonly deleteContainerVersion: (id: number) => Effect.Effect<void, GitHubError>;
  }
>()("@slack-mcp/ci/GitHub") {}
