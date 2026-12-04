import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError, NotFoundError } from "@quickspense/domain";

const mocks = vi.hoisted(() => ({
  createDb: vi.fn(() => ({})),
  updateManualInvoice: vi.fn(),
  createManualInvoice: vi.fn(),
}));

vi.mock("@quickspense/domain", async (original) => {
  const actual = await original<typeof import("@quickspense/domain")>();
  return {
    ...actual,
    createDb: mocks.createDb,
    invoices: {
      ...actual.invoices,
      updateManualInvoice: mocks.updateManualInvoice,
      createManualInvoice: mocks.createManualInvoice,
    },
  };
});
vi.mock("astro:schema", async () => ({ z: (await import("astro/zod")).z }));
vi.mock("astro:actions", async () => import("../node_modules/astro/dist/actions/runtime/server.js"));

import { server } from "@/actions/index";

const id = "11111111-1111-4111-8111-111111111111";
const expectedUpdatedAt = "2026-12-04T18:00:00.000Z";

function context(authenticated = true) {
  return {
    [Symbol.for("astro.actionAPIContext")]: true,
    locals: {
      user: authenticated ? { id: "issuer" } : undefined,
      runtime: { env: { DB: {} } },
      logger: { error: vi.fn() },
    },
  };
}

const update = (fields: unknown, authenticated = true) =>
  server.invoice.updateManual.call(context(authenticated) as never, { id, fields, expectedUpdatedAt });

beforeEach(() => vi.resetAllMocks());

describe("manual invoice update Action", () => {
  it.each(["draft", "sent", "paid", "void"] as const)("saves the authenticated owner's invoice as %s", async (status) => {
    const fields = { status, notes: "Recorded offline" };
    const updated = { id, ...fields };
    mocks.updateManualInvoice.mockResolvedValue(updated);

    expect((await update(fields)).data).toEqual(updated);
    expect(mocks.updateManualInvoice).toHaveBeenCalledWith({}, id, "issuer", fields, expectedUpdatedAt);
  });

  it("rejects an unknown status", async () => {
    expect((await update({ status: "unknown" })).error).toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.updateManualInvoice).not.toHaveBeenCalled();
  });

  it("requires the version shown in the edit form", async () => {
    const result = await server.invoice.updateManual.call(context() as never, {
      id, fields: { status: "draft" },
    });
    expect(result.error).toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.updateManualInvoice).not.toHaveBeenCalled();
  });

  it("requires authentication and maps an inaccessible invoice to not found", async () => {
    expect((await update({ status: "paid" }, false)).error)
      .toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.createDb).not.toHaveBeenCalled();

    mocks.updateManualInvoice.mockRejectedValue(new NotFoundError("Invoice", id));
    expect((await update({ status: "paid" })).error).toMatchObject({ code: "NOT_FOUND" });
  });

  it("reports a conflict if the invoice has Stripe activity", async () => {
    mocks.updateManualInvoice.mockRejectedValue(new ConflictError("Invoice has Stripe payment activity"));
    expect((await update({ status: "paid" })).error).toMatchObject({ code: "CONFLICT" });
  });
});

describe("manual invoice create Action", () => {
  const fields = {
    client_name: "Client",
    client_email: "billing@example.test",
    due_date: "2027-01-01",
    line_items: [{ description: "Service", quantity: 1, unit_price: 1000 }],
  };
  const create = (input: unknown, authenticated = true) =>
    server.invoice.createManual.call(context(authenticated) as never, input);

  it.each([undefined, "draft", "sent", "paid", "void"])("creates an invoice with status %s", async (status) => {
    mocks.createManualInvoice.mockResolvedValue({ id });
    expect((await create({ ...fields, status })).data).toEqual({ id });
    expect(mocks.createManualInvoice).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ ...fields, status: status ?? "draft", userId: "issuer" }),
    );
  });

  it("requires authentication and rejects an unknown status", async () => {
    expect((await create(fields, false)).error).toMatchObject({ code: "UNAUTHORIZED" });
    expect((await create({ ...fields, status: "unknown" })).error)
      .toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.createManualInvoice).not.toHaveBeenCalled();
  });
});
