import { defineConfig } from "astro/config";
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import { fileURLToPath } from "node:url";
import backgroundConfig from "../worker/cloudflare.config.ts";

export default defineConfig({
  output: "server",
  session: false,
  compressHTML: true,
  security: {
    // Allow a 10 MiB receipt and the multipart form overhead.
    actionBodySizeLimit: 11 * 1024 * 1024,
  },
  adapter: cloudflare({
    persistState: { path: "../../.wrangler" },
    remoteBindings: false,
    imageService: "passthrough",
    auxiliaryWorkers: [{
      devOnly: true,
      config: {
        ...backgroundConfig({ mode: "development", isPreview: false }).worker,
        entrypoint: fileURLToPath(new URL("../worker/src/index.ts", import.meta.url)),
      },
    }],
  }),
  integrations: [react()],
  vite: {
    plugins: [
      tailwindcss(),
      viteStaticCopy({
        targets: ["cmaps", "iccs", "standard_fonts", "wasm"].map((directory) => ({
          src: `node_modules/pdfjs-dist/${directory}`,
          dest: "pdfjs",
          rename: { stripBase: 2 },
        })),
      }),
    ],
  },
});
