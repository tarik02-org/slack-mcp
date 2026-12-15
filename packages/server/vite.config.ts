import { defineConfig } from "vite-plus";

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
    minify: false,
    sourcemap: false,
  },
});
