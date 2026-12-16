import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import { createDb } from "../src/db/index.js";
import { categories, parsedExpenses, users } from "../src/db/schema.js";
import * as expenses from "../src/services/expense.js";
import { getLatestParsedExpense } from "../src/services/parse.js";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

it("lists and filters review drafts without duplicating rows or replacing confirmed values", async () => {
  const db = createDb(env.DB);
  const now = new Date();
  await db.insert(users).values([
    { id: "owner", name: "Owner", email: "owner@example.com", createdAt: now, updatedAt: now },
    { id: "other", name: "Other", email: "other@example.com", createdAt: now, updatedAt: now },
  ]);
  await db.insert(categories).values({ id: "supplies", user_id: "owner", name: "Supplies" });
  async function upload(userId = "owner") {
    return expenses.createExpenseForUpload(db, {
      userId,
      file: { fileKey: crypto.randomUUID(), fileName: "receipt.png", fileSize: 32, fileType: "image/png" },
    });
  }

  const receipt = await upload();
  const partial = await upload();
  const noTotal = await upload();
  const missing = await upload();
  const other = await upload("other");
  const processing = await upload();
  const timestamp = "2026-12-16 12:00:00";
  await db.insert(parsedExpenses).values([
    { id: "z-original", expense_id: receipt.id, merchant: "Old Store", created_at: timestamp },
    {
      id: "a-latest", expense_id: receipt.id, merchant: "Costco", total_amount: 0,
      currency: "CAD", purchase_date: "2026-12-12", suggested_category: "Supplies",
      ocr_text: "Receipt text", raw_response: "Raw model response", created_at: timestamp,
    },
    { id: "partial", expense_id: partial.id, total_amount: 1250, currency: "EUR" },
    { id: "no-total", expense_id: noTotal.id, currency: "CAD" },
    { id: "other", expense_id: other.id, merchant: "Costco", purchase_date: "2026-12-12" },
    { id: "processing", expense_id: processing.id, merchant: "Costco", purchase_date: "2026-12-12" },
  ]);
  for (const expense of [receipt, partial, noTotal, missing, other]) {
    await expenses.updateExpenseStatus(db, expense.id, "needs_review");
  }

  const opts = { includeDraftPreview: true };
  const preview = await expenses.listExpenses(db, "owner", { ...opts, status: "needs_review" });
  expect(preview.total).toBe(4);
  const drafts = new Map(preview.items.map((expense) => [expense.id, expense.draft]));
  expect(drafts.get(receipt.id)).toEqual({
    merchant: "Costco", total_amount: 0, currency: "CAD", purchase_date: "2026-12-12",
    suggested_category: "Supplies",
  });
  expect(drafts.get(partial.id)).toMatchObject({ merchant: null, total_amount: 1250 });
  expect(drafts.get(noTotal.id)).toMatchObject({ total_amount: null, currency: "CAD" });
  expect(drafts.get(missing.id)).toBeNull();
  expect((await getLatestParsedExpense(db, receipt.id))?.id).toBe("a-latest");
  const secondPage = await expenses.listExpenses(db, "owner", {
    ...opts, status: "needs_review", limit: 2, offset: 2,
  });
  expect(secondPage.total).toBe(4);
  expect(secondPage.items).toEqual(preview.items.slice(2));
  const standardList = await expenses.listExpenses(db, "owner", { status: "needs_review" });
  expect(standardList.items.find((item) => item.id === receipt.id)).not.toHaveProperty("draft");

  const filtered = { ...opts, search: "Costco", startDate: "2026-12-12", endDate: "2026-12-12" };
  expect(await expenses.listExpenses(db, "owner", filtered)).toMatchObject({
    total: 1, items: [{ id: receipt.id }],
  });
  expect(await expenses.listExpenses(db, "owner", { ...filtered, limit: 1, offset: 1 }))
    .toMatchObject({ total: 1, items: [] });
  expect((await expenses.listExpenses(db, "owner", { ...opts, search: "Old Store" })).total).toBe(0);
  expect((await expenses.listExpenses(db, "owner", { ...opts, categoryId: "supplies" })).total).toBe(0);
  expect((await expenses.listExpenses(db, "owner", { search: "Costco" })).total).toBe(0);

  await expenses.finalizeExpense(db, receipt.id, {
    merchant: "Confirmed Store", amount: 500, currency: "CAD",
    expense_date: "2026-12-13", category_id: "supplies",
  });
  expect((await expenses.listExpenses(db, "owner", filtered)).total).toBe(0);
  expect(await expenses.listExpenses(db, "owner", { ...opts, categoryId: "supplies" })).toMatchObject({
    total: 1,
    items: [{ id: receipt.id, status: "active", merchant: "Confirmed Store", currency: "CAD", draft: null }],
  });
});
