import type { APIRoute } from "astro";
import { expenses, createDb } from "@quickspense/domain";

/**
 * Returns the user's expense counts by status for the dashboard and Expenses tabs.
 */
export const GET: APIRoute = async ({ locals }) => {
  const user = locals.user!;
  const db = createDb(locals.cloudflare.env.DB);

  const counts = await expenses.countExpensesByStatus(db, user.id);
  return new Response(JSON.stringify(counts), {
    headers: { "Content-Type": "application/json" },
  });
};
