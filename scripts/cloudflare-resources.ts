export const productionDatabaseId = "640c1b1c-f15d-49be-9c0a-d7264ec49b5b";
export const previewDatabaseName = "quickspense-preview-db";
export const previewBucketName = "quickspense-preview-receipts";
export const previewWorkerName = "quickspense-worker-staging";

class PreviewConfigurationError extends Error {
  name = "PreviewConfigurationError";
}

export function requirePreviewDatabaseId() {
  const id = process.env.QUICKSPENSE_PREVIEW_DATABASE_ID?.toLowerCase();
  if (!id || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || id === productionDatabaseId) {
    throw new PreviewConfigurationError("Set QUICKSPENSE_PREVIEW_DATABASE_ID to the shared non-production D1 database UUID.");
  }
  return id;
}

export function previewOrigin(workerName: string) {
  const subdomain = process.env.QUICKSPENSE_PREVIEW_SUBDOMAIN;
  const branch = process.env.WORKERS_CI_BRANCH;
  const slug = branch?.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const label = `${slug}-${workerName}`;
  if (!slug || label.length > 63 || !subdomain || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain)) {
    throw new PreviewConfigurationError("Set WORKERS_CI_BRANCH and QUICKSPENSE_PREVIEW_SUBDOMAIN to build a valid workers.dev Preview origin.");
  }
  return `https://${label}.${subdomain}.workers.dev`;
}
