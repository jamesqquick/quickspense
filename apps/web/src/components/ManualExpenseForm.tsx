import { actions } from "astro:actions";
import { toast } from "sonner";
import type { Category } from "@quickspense/domain";
import { ExpenseForm, type ExpenseFormValues } from "./ExpenseForm";
import { Card } from "@/components/ui/card";

/**
 * Standalone manual expense create form for the `/expenses/new` page.
 * Optionally attaches a receipt (no parsing).
 */
export function ManualExpenseForm({ categories }: { categories: Category[] }) {
  const handleSubmit = async (values: ExpenseFormValues) => {
    const amountCents = Math.round(parseFloat(values.amount) * 100);

    const form = new FormData();
    if (values.file) form.append("file", values.file);
    form.append("merchant", values.merchant);
    form.append("amount", String(amountCents));
    form.append("currency", values.currency || "USD");
    form.append("expense_date", values.expense_date);
    if (values.category_id) form.append("category_id", values.category_id);
    if (values.notes) form.append("notes", values.notes);

    const { error } = await actions.expense.create(form);
    if (error) {
      toast.error(error.code === "BAD_REQUEST" ? error.message : "We couldn't create this expense. Please try again.");
      return;
    }

    toast.success("Expense created");
    window.location.href = "/expenses";
  };

  return (
    <Card className="p-6">
      <ExpenseForm
        categories={categories}
        onSubmit={handleSubmit}
        submitLabel="Create Expense"
        submittingLabel="Creating..."
        showReceiptField
      />
    </Card>
  );
}
