import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
    environment: "node",
    // Each test file boots the server with an embedded Postgres (WebAssembly) and applies the
    // migrations. On a 2-core CI runner with files running in parallel that alone can take
    // several seconds, so the 5s default is too tight for the first test in a file.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
