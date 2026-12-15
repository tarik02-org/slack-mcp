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
    minify: false,
    sourcemap: false,
  },
});
