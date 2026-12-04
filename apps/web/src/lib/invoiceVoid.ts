import type Stripe from "stripe";
import { ConflictError, DomainError, NotFoundError, invoicePayments, invoices, type Database, type Invoice } from "@quickspense/domain";
import { createStripeClient, getGuardedStripeLivemode } from "@/lib/stripe";
import { validateSession } from "@/lib/invoiceCheckout";
import { recordRetrievedLegacySession } from "@/lib/invoiceLegacySession";

export class InvoiceVoidUnavailableError extends DomainError {
  constructor() {
    super("Stripe void confirmation is pending. Please retry shortly.", "VOID_UNAVAILABLE", 503);
    this.name = "InvoiceVoidUnavailableError";
  }
}

function unresolvedPayment(): ConflictError {
  return new ConflictError("Resolve outstanding Stripe payments before voiding this invoice.");
}

async function expireCheckout(
  stripe: Stripe, sessionId: string, operation: "void" | "delete", options?: Stripe.RequestOptions,
): Promise<Stripe.Checkout.Session> {
  try {
    return await stripe.checkout.sessions.expire(sessionId, {}, options);
  } catch (error) {
    if (operation === "void") throw error;
    // Checkout may have finished or another deletion may have expired it.
    const session = await stripe.checkout.sessions.retrieve(sessionId, {}, options);
    if (session.status === "complete" || session.status === "expired") return session;
    throw error;
  }
}

async function expireInvoiceCheckouts(
  db: Database, invoice: Invoice, env: Parameters<typeof createStripeClient>[0], operation: "void" | "delete",
): Promise<void> {
  await invoicePayments.cancelUnstartedCheckoutAttempts(db, invoice.id, invoice.user_id);
  const attempts = await invoicePayments.listCheckoutAttempts(db, invoice.id);
  const unresolved = attempts.filter((attempt) => !["expired", "failed"].includes(attempt.state));
  const open = unresolved.filter((attempt) => attempt.stripe_session_id && !["processing", "paid"].includes(attempt.state));
  const legacySessionId = invoice.stripe_charge_scope === "platform" ? invoice.stripe_session_id : null;
  if (operation === "void") {
    if (open.length !== unresolved.length) throw unresolvedPayment();
    if (invoice.status === "sent" && invoice.stripe_charge_scope === "platform" && !legacySessionId) {
      throw new ConflictError("Stripe/support verification is needed for this historical invoice before voiding.");
    }
  }
  if (!open.length && !legacySessionId) return;

  const livemode = getGuardedStripeLivemode(env);
  const stripe = createStripeClient(env);
  for (const attempt of open) {
    if (attempt.invoice_id !== invoice.id || attempt.charge_scope !== "connected"
      || attempt.stripe_connection_id !== invoice.stripe_connection_id || attempt.stripe_account_id !== invoice.stripe_account_id
      || attempt.livemode !== invoice.stripe_livemode || attempt.livemode !== livemode
      || attempt.amount_total !== invoice.total || attempt.currency !== invoice.currency.toLowerCase()) {
      throw new InvoiceVoidUnavailableError();
    }
    const options = { stripeAccount: attempt.stripe_account_id };
    let session: Stripe.Checkout.Session = await stripe.checkout.sessions.retrieve(attempt.stripe_session_id!, {}, options);
    validateSession(session, attempt, invoice);
    if (session.status === "open") {
      session = await expireCheckout(stripe, session.id, operation, options);
      validateSession(session, attempt, invoice);
    }
    if (session.status === "complete" && operation === "delete") continue;
    if (session.status !== "expired" || session.payment_status !== "unpaid") throw unresolvedPayment();
    const expired = await invoicePayments.recordCheckoutSessionExpiration(db, {
      attemptId: attempt.id, stripeAccountId: attempt.stripe_account_id, livemode: attempt.livemode,
      sessionId: session.id, sessionLivemode: session.livemode, sessionStatus: "expired", paymentStatus: "unpaid",
    });
    if (!expired && operation === "void") throw unresolvedPayment();
  }
  if (legacySessionId) {
    let session: Stripe.Checkout.Session = await stripe.checkout.sessions.retrieve(legacySessionId);
    await recordRetrievedLegacySession(db, invoice, session, livemode);
    if (session.status === "open") {
      session = await expireCheckout(stripe, legacySessionId, operation);
      await recordRetrievedLegacySession(db, invoice, session, livemode);
    }
    if (session.status === "complete" && operation === "delete") return;
    if (session.status !== "expired" || session.payment_status !== "unpaid") throw unresolvedPayment();
  }
}

export async function deleteInvoice(
  db: Database, invoiceId: string, userId: string, env: Parameters<typeof createStripeClient>[0],
): Promise<void> {
  const invoice = await invoices.beginInvoiceDeletion(db, invoiceId, userId);
  if (invoice.deleted_at) return;
  if (invoice.status === "sent") await expireInvoiceCheckouts(db, invoice, env, "delete");
  await invoices.deleteInvoice(db, invoiceId, userId);
}

export async function voidInvoice(
  db: Database, invoiceId: string, userId: string, env: Parameters<typeof createStripeClient>[0],
): Promise<Invoice> {
  try {
    const invoice = await invoicePayments.beginInvoiceVoid(db, invoiceId, userId);
    if (invoice.status === "void") return invoice;
    await expireInvoiceCheckouts(db, invoice, env, "void");
    return await invoicePayments.finalizeInvoiceVoid(db, invoiceId, userId);
  } catch (error) {
    if (error instanceof ConflictError || error instanceof NotFoundError || error instanceof InvoiceVoidUnavailableError) throw error;
    throw new InvoiceVoidUnavailableError();
  }
}
