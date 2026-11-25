import { defineConfig } from "vitest/config";

// Unit tests for pure logic. Kept separate from vite.config.ts so the Cloudflare plugin
// doesn't start a Worker runtime for them. (Durable Object tests come in a later step.)
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
  },
});
