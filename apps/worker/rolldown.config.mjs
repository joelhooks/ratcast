import { defineConfig } from "rolldown";

export default defineConfig({
  input: ["src/client/wiki.ts", "src/client/controls.ts"],
  platform: "browser",
  resolve: { conditionNames: ["production", "browser", "import", "default"] },
  plugins: [
    {
      name: "player-cache",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "_headers",
          source: ["/controls.js", "/hls.js", "/wiki.js"]
            .map((path) => `${path}\n  Cache-Control: public, max-age=3600\n`)
            .join(""),
        });
      },
    },
  ],
  output: {
    dir: "dist/player",
    cleanDir: true,
    format: "esm",
    minify: true,
    chunkFileNames: (chunk) =>
      chunk.name.startsWith("hls") ? "hls.js" : "[name]-[hash].js",
  },
});
