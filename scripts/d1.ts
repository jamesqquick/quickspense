import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { previewDatabaseName, productionDatabaseId, requirePreviewDatabaseId } from "./cloudflare-resources.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

export class D1MaintenanceError extends Error {
  name = "D1MaintenanceError";
}

export function runCf(args: string[], capture = false) {
  const result = spawnSync("cf", args, {
    cwd: root,
    encoding: "utf8",
    stdio: capture ? "pipe" : "inherit",
  });
  if (result.error || result.status !== 0) {
    throw new D1MaintenanceError(`cf ${args.slice(0, 2).join(" ")} failed. Check authentication and the target database.`);
  }
  return result.stdout;
}

export function databaseTarget(target: string) {
  if (target === "local") {
    return { id: productionDatabaseId, flags: ["--local", "--persist-to", ".wrangler"] };
  }
  if (target === "production") {
    return { id: productionDatabaseId, flags: [] };
  }
  if (target === "preview") {
    const id = requirePreviewDatabaseId();
    const database = JSON.parse(runCf(["d1", "get", id], true));
    if (database.uuid !== id || database.name !== previewDatabaseName) {
      throw new D1MaintenanceError(`Expected D1 database ${previewDatabaseName}; refusing to use ${id}.`);
    }
    return { id, flags: [] };
  }
  throw new D1MaintenanceError("Choose local, preview, or production.");
}

if (import.meta.main) {
  const [operation, target, ...extra] = process.argv.slice(2);
  if (!target || extra.length || (operation !== "migrate" && !(operation === "verify" && target === "preview"))) {
    throw new D1MaintenanceError("Usage: node scripts/d1.ts migrate <local|preview|production> | verify preview");
  }
  const { id, flags } = databaseTarget(target);
  if (operation === "migrate") {
    const args = [id, "--dir", "migrations", ...flags];
    runCf(["d1", "migrations", "apply", ...args]);
    const pending = JSON.parse(runCf(["d1", "migrations", "list", ...args], true));
    if (!Array.isArray(pending) || pending.length > 0) {
      throw new D1MaintenanceError(`D1 did not confirm all ${target} migrations were applied. Inspect the migration output before retrying.`);
    }
  }
}
