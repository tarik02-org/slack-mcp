/** The workflows' release, nightly and preview steps: `node packages/ci/src/main.ts <command>`. */
import * as GitHubCredentials from "@distilled.cloud/github/Credentials";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { archiveBinaries, collectBinaries, packExe, writeChecksums } from "./binaries.ts";
import { nightlyVersion, publishNightly } from "./nightly.ts";
import { deletePreview, publishPreview } from "./preview.ts";
import { publishRelease, releaseTitle, tagRelease } from "./release.ts";

const versionArgument = Argument.String("version");

const withGitHub = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provide(effect, Layer.mergeAll(GitHubCredentials.CredentialsFromEnv, NodeHttpClient.layerUndici));

const command = Command.make("ci").pipe(
  Command.withSubcommands([
    Command.make("release-title", {}, () => releaseTitle),
    Command.make("tag-release", {}, () => withGitHub(tagRelease)),
    Command.make("publish-release", { version: versionArgument }, ({ version }) => withGitHub(publishRelease(version))),
    Command.make("nightly-version", {}, () => nightlyVersion),
    Command.make("publish-nightly", { version: versionArgument }, ({ version }) => withGitHub(publishNightly(version))),
    Command.make("pack-exe", { targets: Argument.String("targets").pipe(Argument.optional) }, ({ targets }) =>
      packExe(Option.getOrElse(targets, () => "all")),
    ),
    Command.make("collect-binaries", {}, () => collectBinaries()),
    Command.make("archive-binaries", {}, () => archiveBinaries()),
    Command.make("write-checksums", {}, () => writeChecksums()),
    Command.make("publish-preview", { pr: Argument.Int("pr") }, ({ pr }) => withGitHub(publishPreview(pr))),
    Command.make("delete-preview", { pr: Argument.Int("pr") }, ({ pr }) => withGitHub(deletePreview(pr))),
  ]),
);

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  NodeRuntime.runMain,
);
