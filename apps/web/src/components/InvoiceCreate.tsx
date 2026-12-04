import { actions } from "astro:actions";
import { InvoiceForm, buildInvoicePayload, type InvoiceFormValues } from "./InvoiceForm";
import { getApiErrorMessage } from "@/lib/apiError";
import { navigateWithFlashToast } from "@/lib/flashToast";

async function createInvoice(values: InvoiceFormValues) {
  const fallback = "We couldn't create this invoice. Please try again.";
  const result = await actions.invoice.createManual(buildInvoicePayload(values))
    .catch(() => null);
  if (!result?.data) throw new Error(result?.error?.message || fallback);
  return `/invoices/${result.data.id}`;
}

export function InvoiceCreate() {
  return (
    <InvoiceForm
      onCancel={() => {
        window.location.href = "/invoices";
      }}
      onSubmit={async (values) => {
        const path = await createInvoice(values);
        navigateWithFlashToast(path, "success", "Invoice saved");
      }}
      onSaveAndSend={async (values) => {
        const path = await createInvoice(values);
        const fallback = "Invoice saved, but we couldn't confirm that the email was sent.";
        const response = await fetch(`/api${path}/send`, { method: "POST" }).catch(() => null);
        if (response?.ok) {
          navigateWithFlashToast(path, "success", "Invoice sent");
          return;
        }
        const data = await response?.json().catch(() => null);
        const message = getApiErrorMessage(data, fallback);
        navigateWithFlashToast(path, "error", message === fallback ? fallback : `Invoice saved. ${message}`);
      }}
    />
  );
}
