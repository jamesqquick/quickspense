import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import { createDb } from "../src/db/index.js";
import { categories, expenses as expenseRows, parsedExpenses, users } from "../src/db/schema.js";
import * as expenses from "../src/services/expense.js";
import { getLatestParsedExpense } from "../src/services/parse.js";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

it("totals confirmed expenses per currency across the inclusive range", async () => {
  const db = createDb(env.DB);
  const userId = "overview-owner";
  const otherUserId = "overview-other";
  const now = new Date();
  await db.insert(users).values([
    { id: userId, name: "Owner", email: "overview-owner@example.com", createdAt: now, updatedAt: now },
    { id: otherUserId, name: "Other", email: "overview-other@example.com", createdAt: now, updatedAt: now },
  ]);
  const startDate = "2026-12-10";
  const endDate = "2026-12-15";
  const active = { status: "active" as const };
  const startExpense = await expenses.createManualExpense(db, {
    userId, merchant: "Start", date: startDate, amount: 500, currency: "usd",
  });
  const extraExpenses = Array.from({ length: 20 }, () => ({
    id: crypto.randomUUID(), user_id: userId, status: "active" as const,
    expense_date: endDate, amount: 100, currency: "USD",
  }));
  await db.insert(expenseRows).values(extraExpenses.slice(0, 10));
  await db.insert(expenseRows).values(extraExpenses.slice(10));
  await db.insert(expenseRows).values([
    { id: "overview-eur", user_id: userId, status: "active", expense_date: endDate, amount: 750, currency: "EUR" },
    { id: "overview-before", user_id: userId, status: "active", expense_date: "2026-12-09", amount: 80 },
    { id: "overview-after", user_id: userId, status: "active", expense_date: "2026-12-16", amount: 90 },
    { id: "overview-draft", user_id: userId, status: "needs_review", expense_date: startDate, amount: 1000 },
    { id: "overview-other-expense", user_id: otherUserId, status: "active", expense_date: startDate, amount: 2000 },
  ]);

  expect(await expenses.getExpenseOverview(db, userId, { ...active, startDate, endDate })).toEqual({
    count: 22,
    totals: [{ currency: "EUR", amount: 750 }, { currency: "USD", amount: 2500 }],
  });
  const lastPage = await expenses.listExpenses(db, userId, {
    ...active, startDate, endDate, includeOverview: true, offset: 20,
  });
  expect(lastPage.items).toHaveLength(2);
  expect(lastPage).toMatchObject({
    total: 22,
    overview: { count: 22, totals: [{ currency: "EUR", amount: 750 }, { currency: "USD", amount: 2500 }] },
  });
  expect((await expenses.getExpenseOverview(db, userId, { ...active, startDate })).count).toBe(23);
  expect((await expenses.getExpenseOverview(db, userId, { ...active, endDate })).count).toBe(23);
  expect((await expenses.getExpenseOverview(db, userId, active)).count).toBe(24);
  expect(await expenses.getExpenseOverview(db, userId, { startDate: "2027-01-01" })).toEqual({
    count: 0,
    totals: [],
  });

  await expenses.deleteExpense(db, startExpense.id, userId);
  expect(await expenses.getExpenseOverview(db, userId, { ...active, startDate, endDate })).toEqual({
    count: 21,
    totals: [{ currency: "EUR", amount: 750 }, { currency: "USD", amount: 2000 }],
  });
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
  expect(await expenses.getExpenseOverview(db, "owner", filtered)).toEqual({
    count: 1, totals: [{ currency: "CAD", amount: 0 }],
  });
  expect(await expenses.listExpenses(db, "owner", { ...filtered, includeOverview: true })).toMatchObject({
    total: 1, items: [{ id: receipt.id }], overview: { count: 1, totals: [{ currency: "CAD", amount: 0 }] },
  });
  expect(await expenses.getExpenseOverview(db, "owner", { status: "needs_review" })).toEqual({
    count: 4, totals: [{ currency: "CAD", amount: 0 }, { currency: "EUR", amount: 1250 }],
  });
  expect(await expenses.getExpenseOverview(db, "owner", { status: "processing" })).toEqual({
    count: 1, totals: [],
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
  expect(await expenses.getExpenseOverview(db, "owner", { categoryId: "supplies", search: "Confirmed" }))
    .toEqual({ count: 1, totals: [{ currency: "CAD", amount: 500 }] });
  expect(await expenses.getExpenseOverview(db, "owner", { categoryId: "supplies", search: "Costco" }))
    .toEqual({ count: 0, totals: [] });
});
