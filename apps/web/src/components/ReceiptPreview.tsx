import { useState } from "react";
import { actions } from "astro:actions";
import { Download, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PDF_RECEIPT_TYPE, type Expense } from "@quickspense/domain";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { PdfReceiptPreview } from "./PdfReceiptPreview";

type Props = {
  expense: Expense;
  onDeleted: () => void;
};

export function ReceiptPreview({ expense, onDeleted }: Props) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const url = `/api/expenses/${expense.id}/image`;
  const processing = expense.status === "processing";

  async function deleteReceipt() {
    setDeleting(true);
    try {
      const { error } = await actions.expense.deleteReceipt({ id: expense.id });
      if (error) {
        toast.error(error.message);
        return;
      }
      setConfirming(false);
      onDeleted();
      toast.success("Receipt removed");
    } catch {
      toast.error("We couldn't delete this receipt. Please try again.");
    } finally {
      setDeleting(false);
    }
  }

  const receiptActions = (
    <div className="absolute top-2 right-2 z-10 flex gap-1 rounded-xl border border-white/10 bg-slate-900 p-1 shadow-sm">
      <Button asChild variant="ghost" size="icon-lg">
        <a href={url} download={expense.file_name ?? ""} aria-label="Download receipt" title="Download receipt">
          <Download aria-hidden="true" />
        </a>
      </Button>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label="Delete receipt"
          title={processing ? "Wait for receipt processing to finish" : "Delete receipt"}
          disabled={processing}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </DialogTrigger>
    </div>
  );

  return (
    <Dialog open={confirming} onOpenChange={(open) => !deleting && setConfirming(open)}>
      {expense.file_type === PDF_RECEIPT_TYPE ? (
        <PdfReceiptPreview url={url} receiptActions={receiptActions} />
      ) : (
        <div className="relative">
          {receiptActions}
          <div
            role="region"
            aria-label="Receipt image preview"
            tabIndex={0}
            className="max-h-[60dvh] overflow-y-auto rounded-2xl border border-white/10 bg-black/20 [scrollbar-width:thin]"
          >
            <img src={url} alt="Receipt" className="h-auto w-full" />
          </div>
        </div>
      )}
      <DialogContent className="max-w-sm" showClose={!deleting}>
        <DialogHeader>
          <DialogTitle>Delete receipt?</DialogTitle>
          <DialogDescription>
            This permanently deletes the attached file. Your expense and its details will stay.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost" disabled={deleting}>Cancel</Button>
          </DialogClose>
          <Button variant="destructive" onClick={deleteReceipt} disabled={deleting}>
            {deleting ? "Deleting..." : "Delete receipt"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
