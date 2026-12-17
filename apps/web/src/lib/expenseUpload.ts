import {
  createDb,
  createManualExpenseSchema,
  expenses,
  ValidationError,
} from "@quickspense/domain";
import { triggerExpenseWorkflow } from "./workflow";

export async function createExpenseFromForm(form: FormData, locals: App.Locals, userId: string) {
  const env = locals.cloudflare.env;
  const db = createDb(env.DB);
  const file = form.get("file");
  if (typeof file === "string") throw new ValidationError("Upload a receipt file.");

  if (form.get("parse") === "true") {
    if (!file) throw new ValidationError("No receipt file provided.");
    const expense = await expenses.storeReceiptForExpense(env.BUCKET, file, (receipt) =>
      expenses.createExpenseForUpload(db, { userId, file: receipt }),
    );
    const logger = locals.logger.child({ expenseId: expense.id });
    logger.info("Expense created for upload, triggering workflow");
    const trigger = await triggerExpenseWorkflow(
      db, env.WORKER, expense.id, userId, logger, env.WORKER_DEV_URL,
    );
    const current = await expenses.getExpenseForUser(db, expense.id, userId).catch((error) => {
      logger.error("Could not reload uploaded expense", { error });
      return null;
    });
    if (trigger.success) return current ?? { ...expense, workflow_id: trigger.workflowId };
    return { ...(current ?? expense), trigger_error: trigger.error };
  }

  const amount = form.get("amount");
  const parsed = createManualExpenseSchema.safeParse({
    merchant: form.get("merchant"),
    amount: typeof amount === "string" && /^\d+$/.test(amount) ? Number(amount) : NaN,
    currency: form.get("currency") || undefined,
    expense_date: form.get("expense_date"),
    category_id: form.get("category_id") || undefined,
    notes: form.get("notes") || undefined,
  });
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);

  const fields = {
    userId,
    merchant: parsed.data.merchant,
    amount: parsed.data.amount,
    currency: parsed.data.currency,
    date: parsed.data.expense_date,
    categoryId: parsed.data.category_id,
    notes: parsed.data.notes,
  };
  return file
    ? expenses.storeReceiptForExpense(env.BUCKET, file, (receipt) =>
        expenses.createManualExpense(db, { ...fields, file: receipt }),
      )
    : expenses.createManualExpense(db, fields);
}
