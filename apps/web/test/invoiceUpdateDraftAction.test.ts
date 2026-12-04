import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError, NotFoundError } from "@quickspense/domain";

const mocks = vi.hoisted(() => ({
  createDb: vi.fn(() => ({})),
  updateDraftInvoice: vi.fn(),
}));

vi.mock("@quickspense/domain", async (original) => {
  const actual = await original<typeof import("@quickspense/domain")>();
  return {
    ...actual,
    createDb: mocks.createDb,
    invoices: { ...actual.invoices, updateDraftInvoice: mocks.updateDraftInvoice },
  };
});
vi.mock("astro:schema", async () => ({ z: (await import("astro/zod")).z }));
vi.mock("astro:actions", async () => import("../node_modules/astro/dist/actions/runtime/server.js"));

import { server } from "@/actions/index";

const id = "11111111-1111-4111-8111-111111111111";

function invoke(fields: unknown, authenticated = true) {
  const context = {
    [Symbol.for("astro.actionAPIContext")]: true,
    locals: {
      user: authenticated ? { id: "issuer" } : undefined,
      runtime: { env: { DB: {} } },
      logger: { error: vi.fn() },
    },
  };
  return server.invoice.updateDraft.call(context as never, { id, fields });
}

beforeEach(() => vi.resetAllMocks());

describe("invoice draft update Action", () => {
  it.each(["draft", "paid"] as const)("saves the authenticated owner's invoice as %s", async (status) => {
    const fields = { status, notes: "Recorded offline" };
    const updated = { id, ...fields };
    mocks.updateDraftInvoice.mockResolvedValue(updated);

    expect((await invoke(fields)).data).toEqual(updated);
    expect(mocks.updateDraftInvoice).toHaveBeenCalledWith({}, id, "issuer", fields);
  });

  it.each(["sent", "void", "unknown"])("rejects a requested status of %s", async (status) => {
    expect((await invoke({ status })).error).toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.updateDraftInvoice).not.toHaveBeenCalled();
  });

  it("requires authentication and maps an inaccessible invoice to not found", async () => {
    expect((await invoke({ status: "paid" }, false)).error)
      .toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.createDb).not.toHaveBeenCalled();

    mocks.updateDraftInvoice.mockRejectedValue(new NotFoundError("Invoice", id));
    expect((await invoke({ status: "paid" })).error).toMatchObject({ code: "NOT_FOUND" });
  });

  it("reports a conflict if the invoice is no longer a draft", async () => {
    mocks.updateDraftInvoice.mockRejectedValue(new ConflictError("Only draft invoices can be edited"));
    expect((await invoke({ status: "paid" })).error).toMatchObject({ code: "CONFLICT" });
  });
});
