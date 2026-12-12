import { defineConfig } from "rolldown";

export default defineConfig({
  input: "src/client/wiki.ts",
  platform: "browser",
  resolve: { conditionNames: ["production", "browser", "import", "default"] },
  output: {
    dir: "dist/player",
    cleanDir: true,
    format: "esm",
    minify: true,
    chunkFileNames: (chunk) =>
      chunk.name.startsWith("hls") ? "hls.js" : "[name]-[hash].js",
  },
});
