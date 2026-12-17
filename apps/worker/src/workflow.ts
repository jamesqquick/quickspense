import {
  WorkflowEntrypoint,
  WorkflowStep,
  WorkflowEvent,
} from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import {
  createDb,
  createLogger,
  expenses,
  parse,
  PDF_RECEIPT_TYPE,
  type ExpenseStatusUpdate,
} from "@quickspense/domain";
import type { Env } from "./index.js";
import { extractTextFromImage } from "./ai/ocr.js";
import { extractTextFromPdf, ReceiptPdfError } from "./ai/pdf.js";
import {
  extractStructuredData,
  normalizeExtractedData,
} from "./ai/extract.js";
import type { ExpenseStatusDO } from "./expense-status.js";

type WorkflowParams = {
  expenseId: string;
  userId: string;
};

/**
 * Reads the attached receipt, extracts expense fields and saves them for review.
 */
export class ExpenseProcessingWorkflow extends WorkflowEntrypoint<
  Env,
  WorkflowParams
> {
  private notifyStatus(expenseId: string, update: Omit<ExpenseStatusUpdate, "timestamp">): void {
    const stub = this.env.EXPENSE_STATUS_DO.idFromName(expenseId);
    const obj = this.env.EXPENSE_STATUS_DO.get(stub) as DurableObjectStub<ExpenseStatusDO>;
    obj.notify({ ...update, timestamp: Date.now() }).catch(() => {
      // Best-effort: don't fail the workflow if notification fails
    });
  }

  async run(
    event: WorkflowEvent<WorkflowParams>,
    step: WorkflowStep,
  ): Promise<void> {
    const { expenseId, userId } = event.payload;
    const workflowId = event.instanceId;
    const logger = createLogger({
      service: "worker",
      workflow: "expense-processing",
      workflowId,
      expenseId,
      userId,
    });
    logger.info("Workflow starting");

    const db = createDb(this.env.DB);

    const shouldSkip = await step.do("idempotency-check", async () =>
      !(await expenses.claimExpenseReceiptProcessing(db, expenseId, userId, workflowId)),
    );

    if (shouldSkip) {
      logger.info("Workflow skipped by idempotency check");
      return;
    }

    try {
      this.notifyStatus(expenseId, {
        status: "processing",
        step: "mark-processing",
        detail: "Starting receipt processing...",
      });

      // Keep the original file out of the serialized step output.
      const ocrText = await step.do(
        "ocr",
        {
          retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
          timeout: "2 minutes",
        },
        async () => {
          const expense = await expenses.getExpenseForUser(db, expenseId, userId);
          if (expense?.workflow_id !== workflowId || expense.status !== "processing") {
            throw new NonRetryableError("Receipt processing is no longer owned by this workflow");
          }
          if (!expense.file_key || !expense.file_type) {
            throw new Error(`Expense ${expenseId} has no attached receipt`);
          }

          const object = await this.env.BUCKET.get(expense.file_key);
          if (!object) throw new Error(`File not found in R2: ${expense.file_key}`);

          const arrayBuffer = await object.arrayBuffer();
          if (expense.file_type === PDF_RECEIPT_TYPE) {
            try {
              return await extractTextFromPdf(arrayBuffer);
            } catch (error) {
              if (error instanceof ReceiptPdfError) throw new NonRetryableError(error.message);
              throw error;
            }
          }
          const bytes = new Uint8Array(arrayBuffer);
          let binary = "";
          for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
          }
          const base64 = btoa(binary);

          return extractTextFromImage(this.env.AI, base64, expense.file_type);
        },
      );
      this.notifyStatus(expenseId, {
        status: "processing",
        step: "ocr",
        detail: "Reading receipt text...",
      });

      const extracted = await step.do(
        "extract",
        {
          retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
          timeout: "2 minutes",
        },
        async () => extractStructuredData(this.env.AI, ocrText),
      );
      this.notifyStatus(expenseId, {
        status: "processing",
        step: "extract",
        detail: "Extracting receipt data...",
      });

      const normalized = await step.do("normalize", async () =>
        normalizeExtractedData(extracted),
      );
      this.notifyStatus(expenseId, {
        status: "processing",
        step: "normalize",
        detail: "Normalizing data...",
      });

      const persisted = await step.do("persist-results", async () => {
        const expense = await expenses.getExpenseForUser(db, expenseId, userId);
        if (expense?.workflow_id !== workflowId || expense.status !== "processing") return false;
        await parse.createParsedExpense(db, {
          expenseId,
          ocrText,
          merchant: normalized.merchant,
          totalAmount: normalized.totalAmount,
          subtotalAmount: normalized.subtotalAmount,
          taxAmount: normalized.taxAmount,
          tipAmount: normalized.tipAmount,
          currency: normalized.currency,
          purchaseDate: normalized.purchaseDate,
          suggestedCategory: normalized.suggestedCategory,
          rawResponse: JSON.stringify(extracted),
        });
        return true;
      });
      if (persisted === false) return;
      this.notifyStatus(expenseId, {
        status: "processing",
        step: "persist-results",
        detail: "Saving results...",
      });

      const completed = await step.do("mark-needs-review", async () =>
        expenses.completeExpenseReceiptProcessing(db, expenseId, userId, workflowId, "needs_review"),
      );
      if (completed === false) return;
      this.notifyStatus(expenseId, {
        status: "needs_review",
        step: "complete",
        detail: "Processing complete! Ready for review.",
      });
      logger.info("Workflow completed successfully");
    } catch (error) {
      // Log full error detail for observability; surface a friendly message
      // to the user. We never want to leak stack traces, fetch errors, or
      // AI provider responses into the UI.
      logger.error("Workflow failed", { error });
      const userMessage =
        "We couldn't read this receipt. Try a clearer image or a PDF with selectable text, or enter it manually.";
      const failed = await step.do("mark-failed", async () =>
        expenses.completeExpenseReceiptProcessing(db, expenseId, userId, workflowId, "failed", userMessage),
      );
      if (failed === false) return;
      this.notifyStatus(expenseId, {
        status: "failed",
        step: "error",
        detail: userMessage,
      });
    }
  }
}
