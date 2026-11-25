import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

export default defineConfig({
  test: {
    projects: [
      {
        // Pure logic, runs in Node.
        test: { name: "unit", include: ["test/*.test.ts"] },
      },
      {
        // The real Worker and Room Durable Object, running in the Workers runtime with
        // isolated storage per test. Outbound requests go to a fake YouTube.
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: {
              // Fixed test secrets (never the values in .dev.vars).
              bindings: {
                ROOM_PASSWORD: "test-password",
                HOST_PIN: "4321",
                TOKEN_SECRET: "test-token-secret",
                YOUTUBE_API_KEY: "test-youtube-key",
              },
              outboundService: "fake-youtube",
              workers: [{ name: "fake-youtube", modules: true, scriptPath: "./test/worker/fake-youtube.js" }],
            },
          }),
        ],
        test: { name: "worker", include: ["test/worker/**/*.test.ts"] },
      },
    ],
  },
});
