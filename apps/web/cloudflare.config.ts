import { bindings, defineConfig } from "cf/config";
import {
  previewBucketName,
  previewDatabaseName,
  previewOrigin,
  previewWorkerName,
  productionDatabaseId,
  requirePreviewDatabaseId,
} from "../../scripts/cloudflare-resources.ts";

const name = "quickspense-web";

export default defineConfig(({ isPreview, mode }) => {
  const local = mode === "development";
  const origin = isPreview ? previewOrigin(name) : local ? "http://localhost:4321" : "https://quickspense.com";

  return {
    worker: {
      name,
      compatibilityDate: "2026-08-04",
      compatibilityFlags: ["nodejs_compat"],
      observability: { enabled: true },
      env: {
        APP_URL: bindings.text(origin),
        BETTER_AUTH_URL: bindings.text(origin),
        BETTER_AUTH_SECRET: bindings.secret(),
        EMAIL_FROM_NAME: bindings.text("Quickspense"),
        ENVIRONMENT: bindings.text(isPreview ? "preview" : local ? "development" : "production"),
        DB: isPreview
          ? bindings.d1({ name: previewDatabaseName, id: requirePreviewDatabaseId() })
          : bindings.d1({ name: "quickspense-db", id: productionDatabaseId }),
        BUCKET: bindings.r2({ name: isPreview ? previewBucketName : "quickspense-receipts" }),
        WORKER: bindings.worker({ worker: isPreview ? previewWorkerName : "quickspense-worker" }),
        BROWSER: bindings.browser({}),
        ASSETS: bindings.assets(),
        ...(!isPreview && {
          EMAIL_FROM_ADDRESS: bindings.text("noreply@quickspense.com"),
          EMAIL: !local && bindings.sendEmail({}),
          GOOGLE_CLIENT_ID: local ? bindings.secret() : bindings.text("927972585369-ob2ms9ak3oiejm7hr06spehuu0lcaoe1.apps.googleusercontent.com"),
          GOOGLE_CLIENT_SECRET: bindings.secret(),
          STRIPE_CONNECT_CLIENT_ID: local ? bindings.secret() : bindings.text("ca_VMw02XepinDwQj3GVjSeg9ZmAhK8Ma9D"),
          STRIPE_SECRET_KEY: bindings.secret(),
          STRIPE_PUBLISHABLE_KEY: bindings.secret(),
          STRIPE_WEBHOOK_SECRET: bindings.secret(),
          STRIPE_CONNECT_WEBHOOK_SECRET: bindings.secret(),
          WORKER_DEV_URL: local && bindings.secret(),
          STRIPE_ALLOW_LIVE_KEY: local && bindings.secret(),
        }),
      },
    },
  };
});
