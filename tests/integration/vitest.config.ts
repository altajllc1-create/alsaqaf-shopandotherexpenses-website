import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    // Every test runs inside its own transaction that is rolled back (see src/db.ts),
    // so files can run in parallel against the same local database without sharing state.
    pool: "forks",
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
