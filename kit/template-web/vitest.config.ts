import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    coverage: {
      // V8's own coverage (@vitest/coverage-v8), not c8: c8 read 0 % of Vitest's run in Plantes.
      provider: "v8",
      // The app's TypeScript and JavaScript only: an app may keep another language's sources in src/ (Patrimoine's
      // Python engine), which V8 cannot parse.
      include: ["src/**/*.{ts,js,mjs}"],
      // The Node entry only wires the kit's server to the routes (src/app.ts, tested); the hub's launch runs it.
      exclude: ["src/node/server.ts"],
      reporter: ["text", "json-summary"],
      reportsDirectory: "coverage",
      // The floor: pnpm coverage fails under it. Raise it as the app's stage moves (brain standards list --applicable).
      thresholds: { lines: 50, functions: 50, branches: 50, statements: 50 },
    },
  },
});
