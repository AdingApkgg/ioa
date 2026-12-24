import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    env: {
      IOA_ORIGIN: process.env.IOA_ORIGIN ?? "http://localhost:28670",
      DEMO_ORIGIN: process.env.DEMO_ORIGIN ?? "http://127.0.0.1:28671",
    },
    include: ["tests/unit/**/*.test.{ts,tsx}", "apps/web/**/*.test.tsx"],
    maxWorkers: 2,
  },
});
