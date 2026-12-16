import { defineConfig } from "vite-plus";

/**
 * `SEA_TARGETS=linux-x64,linux-arm64,darwin-arm64` cross-builds single binaries (Node SEA) from the
 * bundle, downloading each target's Node; without it `pack:exe` builds for this machine only.
 */
const seaTargets = (process.env["SEA_TARGETS"] ?? "")
  .split(",")
  .filter((target) => target !== "")
  .map((target) => {
    const [platform, arch] = target.split("-");
    if ((platform !== "linux" && platform !== "darwin" && platform !== "win") || (arch !== "x64" && arch !== "arm64")) {
      throw new Error(`SEA_TARGETS: unknown target ${target}`);
    }
    return { platform, arch, nodeVersion: process.versions.node } as const;
  });

export default defineConfig({
  pack: {
    entry: { server: "src/main.ts" },
    outDir: "dist",
    platform: "node",
    target: "node26",
    format: "esm",
    // One self-contained file: every dependency is bundled; only Node's built-ins stay imports.
    deps: { alwaysBundle: [/.*/], onlyBundle: false },
    // Better Auth loads database dialects lazily; inlined, the bundle stays one file.
    outputOptions: { codeSplitting: false },
    // Keeps the injected PT_NOTE SEA blob under 4 MiB (Oracle UEK 6.12 aarch64 rejects >4 MiB PT_NOTE with ENOEXEC).
    minify: true,
    sourcemap: false,
    ...(seaTargets.length === 0 ? {} : { exe: { targets: seaTargets } }),
  },
});
