import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [react(), cloudflare()],
  server: {
    // Allow the temporary HTTPS URL from `cloudflared tunnel --url …` for testing on phones.
    allowedHosts: [".trycloudflare.com"],
  },
});
