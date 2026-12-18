import { eq, ne, and, or, desc, gte, lte, like, sql, count, getTableColumns, isNotNull, isNull } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { expenses, categories, parsedExpenses, expenseReceiptDeletions } from "../db/schema.js";
import type { Expense, ExpenseListItem, ExpenseOverview, ExpenseStatus, ExpenseSummary, PaginatedResult } from "../types.js";
import { ConflictError, NotFoundError, InvalidStateTransitionError } from "../errors.js";
import { validateReceiptFile } from "../receipt-file.js";
import { latestParsedExpenseOrder } from "./parse.js";

// Allowed status transitions. Manual expenses are born `active`. Receipt-uploaded
// expenses pass through processing -> needs_review -> active. `failed` is a
// terminal-ish state from which the user can retry (back to processing).
const VALID_TRANSITIONS: Record<ExpenseStatus, ExpenseStatus[]> = {
  active: [],
  processing: ["needs_review", "failed"],
  needs_review: ["active"],
  failed: ["processing"],
};

type FileMeta = {
  fileKey: string;
  fileName: string;
  fileSize: number;
  fileType: string;
};

export async function storeReceiptForExpense(
  bucket: Pick<R2Bucket, "put" | "delete">,
  receipt: File,
  createExpense: (file: FileMeta) => Promise<Expense>,
): Promise<Expense> {
  const fileType = await validateReceiptFile(receipt);
  const fileKey = `expenses/${crypto.randomUUID()}`;
  await bucket.put(fileKey, receipt, {
    httpMetadata: { contentType: fileType },
  });

  try {
    return await createExpense({
      fileKey,
      fileType,
      fileName: receipt.name,
      fileSize: receipt.size,
    });
  } catch (error) {
    try {
      await bucket.delete(fileKey);
    } catch (cleanupError) {
      console.error("Receipt storage cleanup failed:", fileKey, cleanupError);
    }
    throw error;
  }
}

/**
 * Create an expense in `processing` state from an uploaded receipt.
 * The workflow will populate parsed data and move it to `needs_review`.
 */
export async function createExpenseForUpload(
  db: Database,
  params: {
    userId: string;
    file: FileMeta;
  },
): Promise<Expense> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await db.insert(expenses).values({
    id,
    user_id: params.userId,
    status: "processing",
    merchant: null,
    amount: null,
    currency: "USD",
    expense_date: null,
    category_id: null,
    notes: null,
    file_key: params.file.fileKey,
    file_name: params.file.fileName,
    file_size: params.file.fileSize,
    file_type: params.file.fileType,
    error_message: null,
    workflow_id: null,
    created_at: now,
    updated_at: now,
  });

  return {
    id,
    user_id: params.userId,
    status: "processing",
    merchant: null,
    amount: null,
    currency: "USD",
    expense_date: null,
    category_id: null,
    notes: null,
    file_key: params.file.fileKey,
    file_name: params.file.fileName,
    file_size: params.file.fileSize,
    file_type: params.file.fileType,
    error_message: null,
    workflow_id: null,
    created_at: now,
    updated_at: now,
  };
}

/**
 * Create an expense manually with all fields provided and an optional receipt.
 * Result is `active` immediately.
 */
export async function createManualExpense(
  db: Database,
  params: {
    userId: string;
    merchant: string;
    amount: number;
    currency: string;
    date: string;
    categoryId?: string;
    notes?: string;
    file?: FileMeta;
  },
): Promise<Expense> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await db.insert(expenses).values({
    id,
    user_id: params.userId,
    status: "active",
    merchant: params.merchant,
    amount: params.amount,
    currency: params.currency,
    expense_date: params.date,
    category_id: params.categoryId ?? null,
    notes: params.notes ?? null,
    file_key: params.file?.fileKey ?? null,
    file_name: params.file?.fileName ?? null,
    file_size: params.file?.fileSize ?? null,
    file_type: params.file?.fileType ?? null,
    error_message: null,
    workflow_id: null,
    created_at: now,
    updated_at: now,
  });

  return {
    id,
    user_id: params.userId,
    status: "active",
    merchant: params.merchant,
    amount: params.amount,
    currency: params.currency,
    expense_date: params.date,
    category_id: params.categoryId ?? null,
    notes: params.notes ?? null,
    file_key: params.file?.fileKey ?? null,
    file_name: params.file?.fileName ?? null,
    file_size: params.file?.fileSize ?? null,
    file_type: params.file?.fileType ?? null,
    error_message: null,
    workflow_id: null,
    created_at: now,
    updated_at: now,
  };
}

type ExpenseListFilters = {
  status?: ExpenseStatus;
  startDate?: string;
  endDate?: string;
  categoryId?: string;
  search?: string;
};

function expenseListScope(
  db: Database,
  userId: string,
  { status, startDate, endDate, categoryId, search }: ExpenseListFilters,
  includeDraftPreview: boolean,
) {
  const includeDraft = includeDraftPreview && (!status || status === "needs_review");
  const isDraft = eq(expenses.status, "needs_review");
  const date = includeDraft
    ? sql`case when ${isDraft} then ${parsedExpenses.purchase_date} else ${expenses.expense_date} end`
    : sql`${expenses.expense_date}`;
  const merchant = includeDraft
    ? sql`case when ${isDraft} then ${parsedExpenses.merchant} else ${expenses.merchant} end`
    : expenses.merchant;

  const conditions: SQL[] = [eq(expenses.user_id, userId)];
  if (status) conditions.push(eq(expenses.status, status));
  if (startDate) conditions.push(gte(date, startDate));
  if (endDate) conditions.push(lte(date, endDate));
  if (categoryId) conditions.push(eq(expenses.category_id, categoryId));
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(
      or(like(merchant, pattern), like(expenses.notes, pattern))!,
    );
  }

  const latestDraftId = includeDraft
    ? db
      .select({ id: parsedExpenses.id })
      .from(parsedExpenses)
      .where(eq(parsedExpenses.expense_id, expenses.id))
      .orderBy(...latestParsedExpenseOrder)
      .limit(1)
    : null;

  return {
    where: and(...conditions),
    draftJoin: latestDraftId ? and(isDraft, eq(parsedExpenses.id, latestDraftId)) : undefined,
    isDraft,
  };
}

export async function listExpenses(
  db: Database,
  userId: string,
  opts: ExpenseListFilters & {
    limit?: number;
    offset?: number;
    includeDraftPreview?: boolean;
    includeOverview?: boolean;
  } = {},
): Promise<PaginatedResult<ExpenseListItem> & { overview?: ExpenseOverview }> {
  const { startDate, endDate, search, limit = 20, offset = 0, includeDraftPreview = false } = opts;
  const scope = expenseListScope(db, userId, opts, includeDraftPreview);
  const { where, draftJoin } = scope;
  const order = [desc(expenses.updated_at), desc(expenses.created_at), desc(expenses.id)];
  if (draftJoin) {
    const countQuery = db.select({ total: count().as("total") }).from(expenses);
    const overviewQueries = opts.includeOverview ? [expenseOverviewQuery(db, scope)] : [];
    const [rows, [{ total }], overviewRows] = await db.batch([
      db.select({
        ...getTableColumns(expenses),
        draft: {
          expenseId: parsedExpenses.expense_id,
          // D1 batch results use column names as keys.
          merchant: sql<string | null>`${parsedExpenses.merchant}`.as("draft_merchant"),
          total_amount: parsedExpenses.total_amount,
          currency: sql<string | null>`${parsedExpenses.currency}`.as("draft_currency"),
          purchase_date: parsedExpenses.purchase_date,
          suggested_category: parsedExpenses.suggested_category,
        },
      })
        .from(expenses)
        .leftJoin(parsedExpenses, draftJoin)
        .where(where)
        .orderBy(...order)
        .limit(limit)
        .offset(offset),
      (search || startDate || endDate ? countQuery.leftJoin(parsedExpenses, draftJoin) : countQuery)
        .where(where),
      ...overviewQueries,
    ]);
    const items = rows.map(({ draft, ...row }): ExpenseListItem => {
      const expense = row as Expense;
      if (!draft) return { ...expense, draft: null };
      const { expenseId: _expenseId, ...preview } = draft;
      return { ...expense, draft: preview };
    });
    return overviewRows
      ? { items, total, limit, offset, overview: summarizeExpenseOverview(overviewRows) }
      : { items, total, limit, offset };
  }

  const pageQuery = db.select().from(expenses).where(where).orderBy(...order).limit(limit).offset(offset);
  const countQuery = db.select({ total: count().as("total") }).from(expenses).where(where);
  if (opts.includeOverview) {
    const [items, [{ total }], overviewRows] = await db.batch([
      pageQuery, countQuery, expenseOverviewQuery(db, scope),
    ]);
    return { items: items as Expense[], total, limit, offset, overview: summarizeExpenseOverview(overviewRows) };
  }
  const [items, [{ total }]] = await Promise.all([pageQuery, countQuery]);
  return { items: items as Expense[], total, limit, offset };
}

/**
 * Look up an expense scoped to a specific user. Use this in all user-facing
 * code paths (API routes, Astro Actions, MCP tools) to enforce row-level auth.
 */
export async function getExpenseForUser(
  db: Database,
  expenseId: string,
  userId: string,
): Promise<Expense | null> {
  const [row] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.user_id, userId)));
  return (row as Expense | undefined) ?? null;
}

/**
 * Look up an expense by ID without user scoping. Use only in internal /
 * system callers (workflows, status transitions) that operate without a
 * user session.
 */
export async function getExpenseById(
  db: Database,
  expenseId: string,
): Promise<Expense | null> {
  const [row] = await db
    .select()
    .from(expenses)
    .where(eq(expenses.id, expenseId));
  return (row as Expense | undefined) ?? null;
}

export async function updateExpense(
  db: Database,
  expenseId: string,
  userId: string,
  fields: {
    merchant?: string;
    amount?: number;
    currency?: string;
    expense_date?: string;
    category_id?: string | null;
    notes?: string | null;
  },
): Promise<Expense> {
  const existing = await getExpenseForUser(db, expenseId, userId);
  if (!existing) throw new NotFoundError("Expense", expenseId);

  const updates: Record<string, unknown> = { updated_at: sql`datetime('now')` };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) {
      updates[key] = value;
    }
  }

  await db
    .update(expenses)
    .set(updates)
    .where(and(eq(expenses.id, expenseId), eq(expenses.user_id, userId)));

  const updated = await getExpenseForUser(db, expenseId, userId);
  if (!updated) throw new NotFoundError("Expense", expenseId);
  return updated;
}

export async function updateExpenseStatus(
  db: Database,
  expenseId: string,
  newStatus: ExpenseStatus,
  errorMessage?: string,
): Promise<void> {
  const expense = await getExpenseById(db, expenseId);
  if (!expense) throw new NotFoundError("Expense", expenseId);

  const allowed = VALID_TRANSITIONS[expense.status];
  if (!allowed.includes(newStatus)) {
    throw new InvalidStateTransitionError(expense.status, newStatus);
  }

  await db
    .update(expenses)
    .set({
      status: newStatus,
      error_message: errorMessage ?? null,
      updated_at: sql`datetime('now')`,
    })
    .where(eq(expenses.id, expenseId));
}

export async function updateExpenseWorkflowId(
  db: Database,
  expenseId: string,
  workflowId: string,
): Promise<void> {
  await db
    .update(expenses)
    .set({
      workflow_id: workflowId,
      updated_at: sql`datetime('now')`,
    })
    .where(and(eq(expenses.id, expenseId), eq(expenses.status, "processing"), isNull(expenses.workflow_id)));
}

/**
 * Finalize a receipt-uploaded expense: copy the user-confirmed parsed values
 * into the expense fields and transition to `active`.
 */
export async function finalizeExpense(
  db: Database,
  expenseId: string,
  fields: {
    merchant: string;
    amount: number;
    currency: string;
    expense_date: string;
    category_id?: string;
    notes?: string;
  },
): Promise<void> {
  const expense = await getExpenseById(db, expenseId);
  if (!expense) throw new NotFoundError("Expense", expenseId);
  if (expense.status !== "needs_review") {
    throw new InvalidStateTransitionError(expense.status, "active");
  }

  await db
    .update(expenses)
    .set({
      status: "active",
      merchant: fields.merchant,
      amount: fields.amount,
      currency: fields.currency,
      expense_date: fields.expense_date,
      category_id: fields.category_id ?? null,
      notes: fields.notes ?? null,
      updated_at: sql`datetime('now')`,
    })
    .where(eq(expenses.id, expenseId));
}

export async function detachExpenseReceipt(
  db: Database,
  expenseId: string,
  userId: string,
): Promise<void> {
  const canDetach = and(
    eq(expenses.id, expenseId),
    eq(expenses.user_id, userId),
    ne(expenses.status, "processing"),
    isNotNull(expenses.file_key),
  );
  const [, detached] = await db.batch([
    db.insert(expenseReceiptDeletions).select(
      db.select({
        expense_id: expenses.id,
        user_id: expenses.user_id,
        file_key: sql<string>`${expenses.file_key}`.as("file_key"),
      }).from(expenses).where(canDetach),
    ),
    db.update(expenses).set({
      file_key: null,
      file_name: null,
      file_size: null,
      file_type: null,
      updated_at: sql`datetime('now')`,
    }).where(canDetach).returning({ id: expenses.id }),
  ]);
  if (detached.length) return;
  const expense = await getExpenseForUser(db, expenseId, userId);
  if (!expense) throw new NotFoundError("Expense", expenseId);
  if (expense.file_key) {
    throw new ConflictError("Wait for receipt processing to finish before deleting it.");
  }
}

export async function finishExpenseReceiptDeletion(
  db: Database,
  bucket: Pick<R2Bucket, "delete">,
  expenseId: string,
  userId: string,
): Promise<void> {
  const [pending] = await db.select().from(expenseReceiptDeletions).where(and(
    eq(expenseReceiptDeletions.expense_id, expenseId),
    eq(expenseReceiptDeletions.user_id, userId),
  ));
  if (pending) await deletePendingReceipt(db, bucket, pending);
}

async function deletePendingReceipt(
  db: Database,
  bucket: Pick<R2Bucket, "delete">,
  pending: typeof expenseReceiptDeletions.$inferSelect,
): Promise<void> {
  await bucket.delete(pending.file_key);
  await db.delete(expenseReceiptDeletions).where(and(
    eq(expenseReceiptDeletions.expense_id, pending.expense_id),
    eq(expenseReceiptDeletions.file_key, pending.file_key),
  ));
}

export async function sweepExpenseReceiptDeletions(
  db: Database,
  bucket: Pick<R2Bucket, "delete">,
): Promise<void> {
  const pending = await db.select().from(expenseReceiptDeletions).orderBy(sql`rowid`).limit(20);
  const results = await Promise.allSettled(pending.map((receipt) => deletePendingReceipt(db, bucket, receipt)));
  const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
  if (errors.length) throw new AggregateError(errors, "Receipt storage cleanup failed");
}

export async function claimExpenseReceiptProcessing(
  db: Database,
  expenseId: string,
  userId: string,
  workflowId: string,
): Promise<boolean> {
  const [claimed] = await db.update(expenses).set({
    status: "processing",
    error_message: null,
    workflow_id: workflowId,
    updated_at: sql`datetime('now')`,
  }).where(and(
    eq(expenses.id, expenseId),
    eq(expenses.user_id, userId),
    isNotNull(expenses.file_key),
    or(
      eq(expenses.status, "failed"),
      and(eq(expenses.status, "processing"), or(isNull(expenses.workflow_id), eq(expenses.workflow_id, workflowId))),
    ),
  )).returning({ id: expenses.id });
  return !!claimed;
}

export async function completeExpenseReceiptProcessing(
  db: Database,
  expenseId: string,
  userId: string,
  workflowId: string | null,
  status: "needs_review" | "failed",
  errorMessage?: string,
): Promise<boolean> {
  const [updated] = await db.update(expenses).set({
    status,
    error_message: errorMessage ?? null,
    updated_at: sql`datetime('now')`,
  }).where(and(
    eq(expenses.id, expenseId),
    eq(expenses.user_id, userId),
    eq(expenses.status, "processing"),
    workflowId === null ? isNull(expenses.workflow_id) : eq(expenses.workflow_id, workflowId),
  )).returning({ id: expenses.id });
  return !!updated;
}

export async function deleteExpense(
  db: Database,
  expenseId: string,
  userId: string,
): Promise<void> {
  const existing = await getExpenseForUser(db, expenseId, userId);
  if (!existing) throw new NotFoundError("Expense", expenseId);

  await db
    .delete(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.user_id, userId)));
}

export async function countExpensesByStatus(
  db: Database,
  userId: string,
): Promise<Record<string, number>> {
  const rows = await db
    .select({
      status: expenses.status,
      count: count(),
    })
    .from(expenses)
    .where(eq(expenses.user_id, userId))
    .groupBy(expenses.status);

  const counts: Record<string, number> = {};
  for (const row of rows) {
    counts[row.status] = row.count;
  }
  return counts;
}

export async function getExpenseOverview(
  db: Database,
  userId: string,
  filters: ExpenseListFilters = {},
): Promise<ExpenseOverview> {
  const scope = expenseListScope(db, userId, filters, true);
  return summarizeExpenseOverview(await expenseOverviewQuery(db, scope));
}

function expenseOverviewQuery(
  db: Database,
  { where, draftJoin, isDraft }: ReturnType<typeof expenseListScope>,
) {
  const displayedAmount = draftJoin
    ? sql`CASE WHEN ${isDraft} THEN ${parsedExpenses.total_amount} ELSE ${expenses.amount} END`
    : expenses.amount;
  const displayedCurrency = draftJoin
    ? sql`CASE WHEN ${isDraft} THEN ${parsedExpenses.currency} ELSE ${expenses.currency} END`
    : expenses.currency;
  const currency = sql<string | null>`NULLIF(UPPER(TRIM(${displayedCurrency})), '')`;
  const query = db
    .select({
      currency: currency.as("currency"),
      amount: sql<number | null>`SUM(${displayedAmount})`.as("amount"),
      count: count().as("count"),
    })
    .from(expenses);
  return (draftJoin ? query.leftJoin(parsedExpenses, draftJoin) : query)
    .where(where)
    .groupBy(currency)
    .orderBy(currency);
}

function summarizeExpenseOverview(
  rows: Awaited<ReturnType<typeof expenseOverviewQuery>>,
): ExpenseOverview {
  return {
    count: rows.reduce((total, row) => total + row.count, 0),
    totals: rows.flatMap(({ currency, amount }) => amount === null ? [] : [{ currency, amount }]),
  };
}

/**
 * Spending summary across the user's `active` expenses. Excludes processing /
 * needs_review / failed rows so unconfirmed AI parses don't pollute totals.
 */
export async function getExpenseSummary(
  db: Database,
  userId: string,
  range: Pick<ExpenseListFilters, "startDate" | "endDate"> = {},
): Promise<ExpenseSummary> {
  const { where } = expenseListScope(db, userId, { ...range, status: "active" }, false);

  const [totals] = await db
    .select({
      total: sql<number>`COALESCE(SUM(${expenses.amount}), 0)`,
      count: count(),
    })
    .from(expenses)
    .where(where);

  const byCategory = await db
    .select({
      category_id: expenses.category_id,
      category_name: categories.name,
      total: sql<number>`SUM(${expenses.amount})`,
      count: count(),
    })
    .from(expenses)
    .leftJoin(categories, eq(expenses.category_id, categories.id))
    .where(where)
    .groupBy(expenses.category_id, categories.name)
    .orderBy(desc(sql`SUM(${expenses.amount})`));

  return {
    total: totals?.total ?? 0,
    count: totals?.count ?? 0,
    byCategory,
  };
}
