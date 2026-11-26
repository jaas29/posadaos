import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// Runs against this checkout's real local Supabase stack (see tests/integration/setup.ts).
export default defineConfig({
  resolve: { alias: { "@": resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/integration/**/*.test.ts"],
    environment: "node",
    setupFiles: ["tests/integration/setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
