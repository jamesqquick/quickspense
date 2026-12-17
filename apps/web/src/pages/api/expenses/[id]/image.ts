import type { APIRoute } from "astro";
import { expenses, createDb, PDF_RECEIPT_TYPE } from "@quickspense/domain";

/**
 * Serve an expense's receipt from R2.
 *
 * Authz is enforced via the session cookie: only the owning user can fetch.
 * ETag-based revalidation and a 1-hour private cache keep repeat loads cheap.
 *
 * The existing URL serves images inline and PDFs as downloads.
 */
export const GET: APIRoute = async ({ params, locals, request }) => {
  const user = locals.user;
  if (!user) return new Response("Unauthorized", { status: 401 });
  const db = createDb(locals.cloudflare.env.DB);
  const bucket = locals.cloudflare.env.BUCKET;
  const expenseId = params.id!;

  const expense = await expenses.getExpenseForUser(db, expenseId, user.id);
  if (!expense || !expense.file_key || !expense.file_type) {
    return new Response("Not found", { status: 404 });
  }

  const head = await bucket.head(expense.file_key);
  if (!head) {
    return new Response("File not found", { status: 404 });
  }

  const etag = `"${head.httpEtag.replace(/"/g, "")}"`;
  const isPdf = expense.file_type === PDF_RECEIPT_TYPE;
  const cacheControl = isPdf ? "private, no-store" : "private, max-age=3600, must-revalidate";
  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch && ifNoneMatch === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": cacheControl,
      },
    });
  }

  const object = await bucket.get(expense.file_key);
  if (!object) {
    return new Response("File not found", { status: 404 });
  }

  return new Response(object.body, {
    headers: {
      "Content-Type": expense.file_type,
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
      ...(isPdf ? { "Content-Disposition": "attachment" } : {}),
      ETag: etag,
    },
  });
};
