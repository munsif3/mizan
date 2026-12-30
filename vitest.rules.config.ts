import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/firestore.rules.test.ts"],
    // The longest takes 4 seconds here, and GitHub's machines can be several times slower.
    testTimeout: 45_000,
  },
});
