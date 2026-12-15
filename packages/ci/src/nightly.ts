import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { GitHub } from "./GitHub.ts";
import { assets, commit, serverVersion, setOutputs } from "./workflow.ts";

/** `x.y.z-nightly.<yyyymmdd>.<sha7>` for the workflow's commit, as the `version` output. */
export const nightlyVersion = Effect.gen(function* () {
  const date = DateTime.formatIsoDate(yield* DateTime.now).replaceAll("-", "");
  const sha = (yield* commit).slice(0, 7);
  yield* setOutputs({ version: `${yield* serverVersion}-nightly.${date}.${sha}` });
});

/** Moves the `nightly` tag and prerelease to this commit and replaces its assets with `out/*`. */
export const publishNightly = Effect.fn("publishNightly")(function* (version: string) {
  const github = yield* GitHub;
  const sha = yield* commit;
  yield* github.moveTag("nightly", sha);
  const fields = {
    name: `Nightly (${version})`,
    body: `Built from ${sha.slice(0, 7)} as ${version}. Image: ghcr.io/${github.repository.toLowerCase()}:nightly`,
    prerelease: true,
  };
  const existing = yield* github.releaseByTag("nightly");
  const release = Option.isSome(existing)
    ? yield* github.updateRelease(existing.value.id, fields)
    : yield* github.createRelease("nightly", fields);
  for (const asset of release.assets) {
    yield* github.deleteAsset(asset.id);
  }
  for (const name of yield* assets) {
    yield* github.uploadAsset(release.id, `out/${name}`, name);
  }
});
