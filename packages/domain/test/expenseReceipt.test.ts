import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, expect, it, vi } from "vitest";
import { createDb } from "../src/db/index.js";
import { parsedExpenses, users } from "../src/db/schema.js";
import { ConflictError, NotFoundError } from "../src/errors.js";
import * as expenses from "../src/services/expense.js";
import { getLatestParsedExpense } from "../src/services/parse.js";

const userId = "receipt-owner";
const file = { fileKey: "expenses/test-receipt", fileName: "receipt.png", fileSize: 32, fileType: "image/png" };

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const now = new Date();
  await createDb(env.DB).insert(users).values({
    id: userId,
    name: "Receipt Owner",
    email: "receipt-owner@example.test",
    createdAt: now,
    updatedAt: now,
  });
});

it("deletes just the receipt, keeps the confirmed expense, and can be retried", async () => {
  const db = createDb(env.DB);
  const expense = await expenses.createManualExpense(db, {
    userId,
    merchant: "Coffee Shop",
    amount: 1853,
    currency: "USD",
    date: "2026-12-17",
    notes: "Client meeting",
    file,
  });
  const bucket = { delete: vi.fn(async () => {}) };

  await expenses.detachExpenseReceipt(db, expense.id, userId);
  await expenses.detachExpenseReceipt(db, expense.id, userId);
  await expenses.finishExpenseReceiptDeletion(db, bucket, expense.id, userId);
  await expenses.finishExpenseReceiptDeletion(db, bucket, expense.id, userId);
  expect(bucket.delete).toHaveBeenCalledExactlyOnceWith(file.fileKey);
  expect(await expenses.getExpenseForUser(db, expense.id, userId)).toMatchObject({
    id: expense.id,
    status: "active",
    merchant: "Coffee Shop",
    amount: 1853,
    expense_date: "2026-12-17",
    notes: "Client meeting",
    file_key: null,
    file_name: null,
    file_size: null,
    file_type: null,
  });
});

it("keeps the draft when detaching and resumes failed storage cleanup", async () => {
  const db = createDb(env.DB);
  const expense = await expenses.createExpenseForUpload(db, { userId, file });
  const bucket = { delete: vi.fn(async () => {}) };

  await expect(expenses.detachExpenseReceipt(db, expense.id, "another-user"))
    .rejects.toBeInstanceOf(NotFoundError);

  await db.insert(parsedExpenses).values({ id: crypto.randomUUID(), expense_id: expense.id, merchant: "Draft merchant" });
  await expenses.updateExpenseStatus(db, expense.id, "needs_review");
  await expenses.detachExpenseReceipt(db, expense.id, userId);
  bucket.delete.mockRejectedValueOnce(new Error("Storage unavailable"));
  await expect(expenses.finishExpenseReceiptDeletion(db, bucket, expense.id, userId)).rejects.toThrow("Storage unavailable");
  expect(await expenses.getExpenseForUser(db, expense.id, userId)).toMatchObject({ status: "needs_review", file_key: null });
  expect(await getLatestParsedExpense(db, expense.id)).toMatchObject({ merchant: "Draft merchant" });

  await expenses.finishExpenseReceiptDeletion(db, bucket, expense.id, "another-user");
  expect(bucket.delete).toHaveBeenCalledTimes(1);
  await expenses.finishExpenseReceiptDeletion(db, bucket, expense.id, userId);
  expect(bucket.delete).toHaveBeenCalledTimes(2);
});

it("lets either receipt deletion or a processing retry claim a failed expense", async () => {
  const db = createDb(env.DB);
  const retryFirst = await expenses.createExpenseForUpload(db, { userId, file });
  await expenses.updateExpenseStatus(db, retryFirst.id, "failed");
  expect(await expenses.claimExpenseReceiptProcessing(db, retryFirst.id, userId, "retry-1")).toBe(true);
  expect(await expenses.claimExpenseReceiptProcessing(db, retryFirst.id, userId, "retry-2")).toBe(false);
  await expenses.updateExpenseWorkflowId(db, retryFirst.id, "retry-2");
  expect(await expenses.completeExpenseReceiptProcessing(db, retryFirst.id, userId, "retry-2", "failed")).toBe(false);
  expect(await expenses.completeExpenseReceiptProcessing(db, retryFirst.id, userId, null, "failed")).toBe(false);
  await expect(expenses.detachExpenseReceipt(db, retryFirst.id, userId)).rejects.toBeInstanceOf(ConflictError);
  expect(await expenses.completeExpenseReceiptProcessing(db, retryFirst.id, userId, "retry-1", "failed")).toBe(true);

  const deleteFirst = await expenses.createExpenseForUpload(db, { userId, file });
  await expenses.updateExpenseStatus(db, deleteFirst.id, "failed");
  await expenses.detachExpenseReceipt(db, deleteFirst.id, userId);
  expect(await expenses.claimExpenseReceiptProcessing(db, deleteFirst.id, userId, "late-retry")).toBe(false);
  expect(await expenses.getExpenseForUser(db, deleteFirst.id, userId))
    .toMatchObject({ status: "failed", file_key: null });
  await expenses.finishExpenseReceiptDeletion(db, { delete: vi.fn(async () => {}) }, deleteFirst.id, userId);
});

it("retains the cleanup record if clearing it fails after the file was deleted", async () => {
  const db = createDb(env.DB);
  const expense = await expenses.createExpenseForUpload(db, { userId, file });
  await expenses.updateExpenseStatus(db, expense.id, "failed");
  await expenses.detachExpenseReceipt(db, expense.id, userId);
  const bucket = { delete: vi.fn(async () => {}) };
  const deleteRecord = vi.spyOn(db, "delete").mockImplementationOnce(() => {
    throw new Error("Database unavailable");
  });

  await expect(expenses.finishExpenseReceiptDeletion(db, bucket, expense.id, userId)).rejects.toThrow("Database unavailable");
  deleteRecord.mockRestore();
  expect(await expenses.getExpenseForUser(db, expense.id, userId)).toMatchObject({ file_key: null });
  await expenses.deleteExpense(db, expense.id, userId);
  await expenses.sweepExpenseReceiptDeletions(db, bucket);
  expect(bucket.delete).toHaveBeenCalledTimes(2);
});
