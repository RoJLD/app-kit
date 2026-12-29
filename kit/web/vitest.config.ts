import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**"],
      // Made by scripts/page-bundle.mjs --kit from files counted here already.
      exclude: ["src/client/*.global.js"],
      reporter: ["text", "json-summary"],
      reportsDirectory: "coverage",
      thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 },
    },
  },
});
