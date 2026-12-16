/** The workflows' release, nightly and preview steps: `node packages/ci/src/main.ts <command>`. */
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { collectBinaries, packExe } from "./binaries.ts";
import { GitHubLive } from "./GitHubLive.ts";
import { nightlyVersion, publishNightly } from "./nightly.ts";
import { deletePreviewImage } from "./preview.ts";
import { publishRelease, tagRelease } from "./release.ts";

const versionArgument = Argument.String("version");

const withGitHub = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provide(effect, GitHubLive.pipe(Layer.provide(NodeHttpClient.layerUndici)));

const command = Command.make("ci").pipe(
  Command.withSubcommands([
    Command.make("tag-release", {}, () => withGitHub(tagRelease)),
    Command.make("publish-release", { version: versionArgument }, ({ version }) => withGitHub(publishRelease(version))),
    Command.make("nightly-version", {}, () => nightlyVersion),
    Command.make("publish-nightly", { version: versionArgument }, ({ version }) => withGitHub(publishNightly(version))),
    Command.make("pack-exe", { targets: Argument.String("targets").pipe(Argument.optional) }, ({ targets }) =>
      packExe(Option.getOrElse(targets, () => "all")),
    ),
    Command.make("collect-binaries", { label: Argument.String("label") }, ({ label }) => collectBinaries(label)),
    Command.make("delete-preview-image", { pr: Argument.Int("pr") }, ({ pr }) => withGitHub(deletePreviewImage(pr))),
  ]),
);

Command.run(command, { version: "0.0.0" }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
