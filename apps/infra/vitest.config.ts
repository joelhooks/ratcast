import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    maxWorkers: 1,
    setupFiles: ["test/alchemy-home.setup.ts"],
  },
});
