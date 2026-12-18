import { createLogger, expenses, type Database } from "@quickspense/domain";
import { beforeEach, expect, it, vi } from "vitest";
import { createExpenseFromForm } from "../src/lib/expenseUpload";
import { triggerExpenseWorkflow } from "../src/lib/workflow";

vi.mock("@quickspense/domain", async (importOriginal) => {
  const domain = await importOriginal<typeof import("@quickspense/domain")>();
  return {
    ...domain,
    createDb: vi.fn(),
    expenses: { ...domain.expenses, createManualExpense: vi.fn(), updateExpenseWorkflowId: vi.fn() },
  };
});

beforeEach(() => vi.resetAllMocks());

it.each(["1e+21", "42cents", "9007199254740992"])("rejects invalid or unsafe cents: %s", async (amount) => {
  const form = new FormData();
  form.set("merchant", "Test Coffee");
  form.set("expense_date", "2026-12-16");
  form.set("amount", amount);
  const locals = { cloudflare: { env: {} } } as App.Locals;

  await expect(createExpenseFromForm(form, locals, "owner")).rejects.toThrow();
  expect(expenses.createManualExpense).not.toHaveBeenCalled();
});

it("reuses the request ID on retry and does not start again if only the D1 update fails", async () => {
  const fetch = vi.fn()
    .mockRejectedValueOnce(new Error("connection lost"))
    .mockResolvedValueOnce(Response.json({ workflowId: "workflow" }));
  vi.mocked(expenses.updateExpenseWorkflowId).mockRejectedValue(new Error("database offline"));
  const logger = createLogger({ service: "test" });
  vi.spyOn(logger, "error").mockImplementation(() => {});

  await expect(triggerExpenseWorkflow({} as Database, { fetch } as Fetcher, "expense", "owner", logger))
    .resolves.toEqual({ success: true, workflowId: "workflow" });
  expect(fetch).toHaveBeenCalledTimes(2);
  const body = JSON.parse(fetch.mock.calls[0][1].body);
  expect(body).toMatchObject({ expenseId: "expense", userId: "owner", workflowId: expect.any(String) });
  expect(fetch.mock.calls[1][1].body).toBe(fetch.mock.calls[0][1].body);
});
