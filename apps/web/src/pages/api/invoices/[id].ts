import type { APIRoute } from "astro";
import {
  invoices,
  updateInvoiceSchema,
  createDb,
  DomainError,
} from "@quickspense/domain";
import { deleteInvoice } from "@/lib/invoiceVoid";

export const GET: APIRoute = async ({ params, locals }) => {
  const user = locals.user!;
  const db = createDb(locals.cloudflare.env.DB);
  const invoiceId = params.id!;

  const invoice = await invoices.getInvoice(db, invoiceId, user.id);
  if (!invoice) {
    return new Response(JSON.stringify({ error: "Invoice not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify(invoice), {
    headers: { "Content-Type": "application/json" },
  });
};

export const PATCH: APIRoute = async ({ params, request, locals }) => {
  try {
    const user = locals.user!;
    const db = createDb(locals.cloudflare.env.DB);
    const invoiceId = params.id!;

    const body = await request.json();
    const parsed = updateInvoiceSchema.safeParse(body);
    if (!parsed.success) {
      return new Response(
        JSON.stringify({ error: parsed.error.issues[0].message }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    const updated = await invoices.updateDraftInvoice(
      db,
      invoiceId,
      user.id,
      parsed.data,
    );
    return new Response(JSON.stringify(updated), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (e: unknown) {
    if (e instanceof DomainError) {
      return new Response(JSON.stringify({ error: e.message }), {
        status: e.statusCode,
        headers: { "Content-Type": "application/json" },
      });
    }
    locals.logger.error("Update invoice error", { error: e });
    return new Response(
      JSON.stringify({ error: "Internal server error" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
};

export const DELETE: APIRoute = async ({ params, locals }) => {
  const user = locals.user;
  if (!user) return new Response(null, { status: 401 });
  try {
    const env = locals.cloudflare.env;
    await deleteInvoice(createDb(env.DB), params.id!, user.id, env);
    return new Response(null, { status: 204 });
  } catch (e: unknown) {
    if (e instanceof DomainError && e.statusCode === 404) {
      return new Response(JSON.stringify({ error: "Invoice not found." }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    locals.logger.error("Invoice deletion failed");
    return new Response(
      JSON.stringify({ error: "We couldn't finish deleting this invoice. Please try again." }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    );
  }
};
