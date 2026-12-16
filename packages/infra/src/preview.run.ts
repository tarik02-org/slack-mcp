/**
 * The PR preview's sticky comment, as an Alchemy stack: one stage per PR (`pr-<n>`), deployed on
 * every labeled push and destroyed when the PR closes or loses the `preview` label. CI keeps the
 * stage's state in `.alchemy/` and caches it per PR (see `.github/workflows/preview.yml`).
 */
import * as GitHub from "@alchemy.run/github";
import { Stack } from "alchemy/Stack";
import { localState } from "alchemy/State";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

/** What the workflow passes in; `destroy` needs only the repository and the PR. */
const Preview = Config.all({
  repository: Config.String("GITHUB_REPOSITORY"),
  pullRequest: Config.Int("PR_NUMBER"),
  headSha: Config.String("HEAD_SHA").pipe(Config.withDefault("")),
  image: Config.String("PREVIEW_IMAGE").pipe(Config.withDefault("")),
  tag: Config.String("PREVIEW_TAG").pipe(Config.withDefault("")),
  version: Config.String("PREVIEW_VERSION").pipe(Config.withDefault("")),
  releaseUrl: Config.String("RELEASE_URL").pipe(Config.withDefault("")),
  runUrl: Config.String("RUN_URL").pipe(Config.withDefault("")),
});

export default Stack(
  "slack-mcp-preview",
  { providers: GitHub.providers(), state: localState() },
  Effect.gen(function* () {
    const preview = yield* Preview;
    const [owner = "", repository = ""] = preview.repository.split("/");
    const comment = yield* GitHub.Comment("preview", {
      owner,
      repository,
      issueNumber: preview.pullRequest,
      allowDelete: true,
      body: `
        ### Preview of \`${preview.headSha.slice(0, 7)}\`

        | Artifact | Reference |
        | --- | --- |
        | Image | \`${preview.image}\` |
        | Release | [\`${preview.tag}\`](${preview.releaseUrl}) (Linux, macOS, Windows, bundle, SHA256SUMS) |
        | mise | \`mise x github:${preview.repository}@${preview.version} -- slack-mcp stdio\` |
        | Run | [logs](${preview.runUrl}) |

        Remove the \`preview\` label or close the PR to delete the preview.
      `,
    });
    return { comment: comment.htmlUrl };
  }),
);
