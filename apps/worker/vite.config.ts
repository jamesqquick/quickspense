import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare({ persistState: { path: "../../.wrangler" }, remoteBindings: false })],
  server: { port: 8787, strictPort: true },
});
