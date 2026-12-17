import { expenses, RECEIPT_START_ERROR, type Logger, type Database } from "@quickspense/domain";

type TriggerResult =
  | { success: true; workflowId: string }
  | { success: false; error: string };

/**
 * Trigger the expense-processing workflow (OCR + extract + persist parsed
 * data on an uploaded receipt).
 *
 * In production, uses the Service Binding (`worker.fetch`).
 * In local dev (when `workerDevUrl` is set), uses a plain HTTP fetch to the
 * separately running local Worker. Otherwise the development Service Binding
 * calls the auxiliary Worker in the same runtime.
 *
 * Retries once on failure. If both attempts fail, marks the expense as
 * `failed` with a descriptive error message so the user can see what
 * happened and reprocess.
 */
export async function triggerExpenseWorkflow(
  db: Database,
  worker: Fetcher,
  expenseId: string,
  userId: string,
  logger?: Logger,
  workerDevUrl?: string,
): Promise<TriggerResult> {
  const body = JSON.stringify({ expenseId, userId, workflowId: crypto.randomUUID() });
  let lastError: unknown = null;

  const useDirectFetch = Boolean(workerDevUrl);
  const targetUrl = workerDevUrl
    ? `${workerDevUrl.replace(/\/$/, "")}/workflow/trigger`
    : "https://worker/workflow/trigger";

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = useDirectFetch
        ? await fetch(targetUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
          })
        : await worker.fetch(targetUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
          });

      if (res.ok) {
        const { workflowId } = (await res.json()) as { workflowId: string };
        await expenses.updateExpenseWorkflowId(db, expenseId, workflowId).catch((error) => {
          logger?.error("Could not save started workflow ID", { expenseId, workflowId, error });
        });
        return { success: true, workflowId };
      }

      lastError = new Error(`Worker returned ${res.status}`);
    } catch (e) {
      lastError = e;
    }

    if (attempt === 1) {
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  // User-facing message. Intentionally generic — internal failure modes
  // (network, fetch, status codes) are noise to the user. Full details go
  // to the structured logger so we can debug from observability tools.
  logger?.error("Workflow trigger failed after retries", {
    expenseId,
    userId,
    error: lastError,
  });

  // Move to 'failed' only for newly created `processing` expenses (initial
  // upload). Reprocess attempts leave the expense in its existing state and
  // surface the error via HTTP status.
  try {
    const current = await expenses.getExpenseById(db, expenseId);
    if (current?.status === "processing" && !current.workflow_id) {
      await expenses.updateExpenseStatus(db, expenseId, "failed", RECEIPT_START_ERROR);
    }
  } catch (e) {
    logger?.error("Failed to mark expense as failed", { expenseId, error: e });
  }

  return { success: false, error: RECEIPT_START_ERROR };
}
