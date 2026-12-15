import * as Effect from "effect/Effect";

import { GitHub } from "./GitHub.ts";

/** Deletes the container image versions tagged `pr-<n>`, if any. */
export const deletePreviewImage = Effect.fn("deletePreviewImage")(function* (pr: number) {
  const github = yield* GitHub;
  const versions = yield* github.containerVersions;
  const tagged = versions.filter((version) => version.metadata.container.tags.includes(`pr-${pr}`));
  for (const version of tagged) {
    yield* github.deleteContainerVersion(version.id);
  }
  yield* Effect.logInfo(`deleted ${tagged.length} image version(s) tagged pr-${pr}`);
});
