import { bindings, defineConfig, exports, triggers } from "cf/config";
import {
  previewBucketName,
  previewDatabaseName,
  previewWorkerName,
  productionDatabaseId,
  requirePreviewDatabaseId,
} from "../../scripts/cloudflare-resources.ts";

export default defineConfig(({ mode, isPreview }) => {
  if (isPreview) throw new TypeError("Deploy the shared background Worker with the staging mode.");
  const staging = mode === "staging";
  const name = staging ? previewWorkerName : "quickspense-worker";
  const workflowName = staging ? "expense-processing-staging" : "expense-processing";

  return {
    worker: {
      name,
      ...(staging && { workersDev: false, previewUrls: false }),
      compatibilityDate: "2025-04-21",
      compatibilityFlags: ["nodejs_compat"],
      entrypoint: "src/index.ts",
      observability: { enabled: true },
      triggers: [triggers.scheduled({ schedule: "0 * * * *" })],
      env: {
        BETTER_AUTH_URL: !staging && bindings.text(mode === "development" ? "http://localhost:8787" : "https://quickspense.com"),
        BETTER_AUTH_SECRET: bindings.secret(),
        DB: staging
          ? bindings.d1({ name: previewDatabaseName, id: requirePreviewDatabaseId() })
          : bindings.d1({ name: "quickspense-db", id: productionDatabaseId }),
        BUCKET: bindings.r2({ name: staging ? previewBucketName : "quickspense-receipts" }),
        EXPENSE_STATUS_DO: bindings.durableObject({ worker: name, exportName: "ExpenseStatusDO" }),
        EXPENSE_WORKFLOW: bindings.workflow({ name: workflowName, worker: name, exportName: "ExpenseProcessingWorkflow" }),
        AI: bindings.ai({}),
      },
      exports: {
        ...(!staging && {
          ReceiptStatusDO: exports.durableObject({ renamedTo: "ExpenseStatusDO", state: "renamed" }),
        }),
        ExpenseStatusDO: exports.durableObject({ storage: "sqlite" }),
        ExpenseProcessingWorkflow: exports.workflow({ name: workflowName }),
      },
    },
  };
});
