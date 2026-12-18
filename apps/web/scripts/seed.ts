import { hashPassword } from "better-auth/crypto";
import { databaseTarget, D1MaintenanceError, runCf } from "../../../scripts/d1.ts";
import { fixtureUser, quickspenseFixtures } from "./quickspense-fixtures.ts";

const [target, ...extra] = process.argv.slice(2);
if (extra.length || (target !== "local" && target !== "preview")) {
  throw new D1MaintenanceError("Usage: pnpm db:seed <local|preview>");
}

const password = process.env.SEED_TEST_PASSWORD;
if (!password || password.length < 7 || password.length > 128) {
  throw new D1MaintenanceError("Set SEED_TEST_PASSWORD to a test-only password of 7–128 characters.");
}

const { id, flags } = databaseTarget(target);
const rows = JSON.parse(runCf([
  "d1", "raw", id, ...flags, "--sql", "SELECT id, email FROM users WHERE id = ? OR lower(email) = ?",
  "--params", fixtureUser.id, fixtureUser.email,
], true));
if (!Array.isArray(rows) || !Array.isArray(rows[0]?.results?.rows)) {
  throw new D1MaintenanceError("Could not verify the fixture user in D1. Apply migrations before seeding.");
}
const previousEmail = "reviewer@example.test";
const fixtureRows: [string, string][] = rows[0].results.rows;
if (fixtureRows.some(([id, email]) => id !== fixtureUser.id || (email !== fixtureUser.email && email !== previousEmail))) {
  throw new D1MaintenanceError("The fixture user ID or email already belongs to another account.");
}

const passwordHash = await hashPassword(password);
if (fixtureRows[0]?.[1] === previousEmail) {
  const timestamp = String(Date.now());
  const updates = [
    {
      sql: "UPDATE accounts SET password = ?, updated_at = ? WHERE user_id = ? AND provider_id = 'credential' AND EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ?)",
      params: [passwordHash, timestamp, fixtureUser.id, fixtureUser.id, previousEmail],
    },
    {
      sql: "UPDATE users SET email = ?, updated_at = ? WHERE id = ? AND email = ?",
      params: [fixtureUser.email, timestamp, fixtureUser.id, previousEmail],
    },
  ];
  const result = JSON.parse(runCf(["d1", "raw", id, ...flags, "--batch", JSON.stringify(updates)], true));
  if (!Array.isArray(result) || result.length !== updates.length || result.some((item) => item.success !== true)) {
    throw new D1MaintenanceError("D1 did not confirm the fixture account update.");
  }
}

for (const { sql, params } of quickspenseFixtures(passwordHash)) {
  const result = JSON.parse(runCf(["d1", "raw", id, ...flags, "--sql", sql, "--params", ...params.map(String)], true));
  if (result[0]?.success !== true) {
    throw new D1MaintenanceError("D1 did not confirm a fixture write. Rerun the seed after resolving the error.");
  }
}
console.log(`Quickspense fixtures available in ${target} D1 for ${fixtureUser.email}.`);
