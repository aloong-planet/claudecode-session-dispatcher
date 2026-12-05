import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The end-to-end suite (`pnpm test:e2e`): the app's test build, driven over WebDriver with its window hidden, and the
// self-tests of the harness that runs it. See e2e/README.md.
export default defineConfig({
  test: {
    root: dirname(fileURLToPath(import.meta.url)),
    projects: [
      { extends: true, test: { name: "harness", include: ["support/**/*.test.ts"] } },
      {
        extends: true,
        test: {
          name: "app",
          include: ["**/*.e2e.ts"],
          globalSetup: ["support/build.ts"],
          // One app at a time: each run's app and tmux server are its own, but the frontmost app is shared.
          fileParallelism: false,
          testTimeout: 120_000,
          hookTimeout: 180_000,
        },
      },
    ],
  },
});
