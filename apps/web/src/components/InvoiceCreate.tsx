import { actions } from "astro:actions";
import { InvoiceForm, buildInvoicePayload } from "./InvoiceForm";
import { navigateWithFlashToast } from "@/lib/flashToast";

export function InvoiceCreate() {
  return (
    <InvoiceForm
      onCancel={() => {
        window.location.href = "/invoices";
      }}
      onSubmit={async (values) => {
        const fallback = "We couldn't create this invoice. Please try again.";
        const result = await actions.invoice.createManual(buildInvoicePayload(values))
          .catch(() => null);
        if (!result?.data) throw new Error(result?.error?.message || fallback);
        navigateWithFlashToast(`/invoices/${result.data.id}`, "success", "Invoice saved");
      }}
    />
  );
}
