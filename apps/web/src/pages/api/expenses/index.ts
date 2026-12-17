import type { APIRoute } from "astro";
import {
  expenses,
  listExpensesSchema,
  createManualExpenseSchema,
  createDb,
  ValidationError,
} from "@quickspense/domain";
import { createExpenseFromForm } from "../../../lib/expenseUpload";

export const GET: APIRoute = async ({ locals, url }) => {
  const user = locals.user!;
  const db = createDb(locals.cloudflare.env.DB);

  const params = listExpensesSchema.safeParse({
    status: url.searchParams.get("status") || undefined,
    startDate: url.searchParams.get("startDate") || undefined,
    endDate: url.searchParams.get("endDate") || undefined,
    categoryId: url.searchParams.get("categoryId") || undefined,
    search: url.searchParams.get("search") || undefined,
    limit: url.searchParams.get("limit") || 20,
    offset: url.searchParams.get("offset") || 0,
  });

  if (!params.success) {
    return new Response(
      JSON.stringify({ error: params.error.issues[0].message }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const list = await expenses.listExpenses(db, user.id, {
    ...params.data,
    includeDraftPreview: url.searchParams.get("includeDraftPreview") === "true",
    includeOverview: url.searchParams.get("includeOverview") === "true",
  });
  return new Response(JSON.stringify(list), {
    headers: { "Content-Type": "application/json" },
  });
};

/**
 * Create an expense.
 *
 * Two content types are accepted:
 *   1. application/json with manual expense fields, no receipt attachment.
 *   2. multipart/form-data with a receipt `file`. Use `parse=true` to queue
 *      processing, or provide manual fields to attach the file without parsing.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  const user = locals.user;
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const contentType = request.headers.get("Content-Type") || "";

    if (contentType.includes("application/json")) {
      const db = createDb(locals.cloudflare.env.DB);
      const body = await request.json();
      const parsed = createManualExpenseSchema.safeParse(body);
      if (!parsed.success) {
        return new Response(
          JSON.stringify({ error: parsed.error.issues[0].message }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      const expense = await expenses.createManualExpense(db, {
        userId: user.id,
        merchant: parsed.data.merchant,
        amount: parsed.data.amount,
        currency: parsed.data.currency,
        date: parsed.data.expense_date,
        categoryId: parsed.data.category_id,
        notes: parsed.data.notes,
      });

      return new Response(JSON.stringify(expense), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }

    const formData = await request.formData();
    if (!formData.has("file")) {
      return Response.json({ error: "No file provided" }, { status: 400 });
    }
    const expense = await createExpenseFromForm(formData, locals, user.id);
    return Response.json(expense, { status: 201 });
  } catch (e: unknown) {
    if (e instanceof ValidationError) {
      return Response.json({ error: e.message }, { status: 400 });
    }
    console.error("Create expense error:", e);
    return new Response(
      JSON.stringify({ error: "Internal server error" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
};
