import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expenses, MAX_RECEIPT_SIZE, type Database } from "@quickspense/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/index.js";
import { createServer } from "../src/mcp/server.js";

vi.mock("@quickspense/domain", async (importOriginal) => {
  const domain = await importOriginal<typeof import("@quickspense/domain")>();
  return {
    ...domain,
    expenses: {
      ...domain.expenses,
      createExpenseForUpload: vi.fn(),
      completeExpenseReceiptProcessing: vi.fn(),
      updateExpenseWorkflowId: vi.fn(),
    },
  };
});

const receipt = {
  filename: "receipt.pdf",
  mimeType: "application/pdf",
  base64: btoa("%PDF-1.4\n"),
};

describe("upload_receipt MCP tool", () => {
  const db = {} as Database;
  const put = vi.fn();
  const remove = vi.fn();
  const start = vi.fn();
  const env = {
    BUCKET: { put, delete: remove },
    EXPENSE_WORKFLOW: { create: start },
  } as unknown as Env;
  let client: Client;

  beforeEach(async () => {
    vi.resetAllMocks();
    vi.mocked(expenses.createExpenseForUpload).mockResolvedValue({ id: "expense" } as Awaited<
      ReturnType<typeof expenses.createExpenseForUpload>
    >);
    vi.mocked(expenses.completeExpenseReceiptProcessing).mockResolvedValue(true);
    start.mockResolvedValue({ id: "workflow" });
    const server = createServer(env, db, "owner");
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "receipt-test", version: "1.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
  });

  async function upload(overrides: Partial<typeof receipt> = {}) {
    const response = await client.callTool({
      name: "upload_receipt",
      arguments: { ...receipt, ...overrides },
    });
    const [content] = response.content as { text: string }[];
    return { isError: response.isError, text: content.text };
  }

  it("publishes the supported types and uploads a PDF for the authenticated owner", async () => {
    const { tools } = await client.listTools();
    const tool = tools.find(({ name }) => name === "upload_receipt");
    expect(tool?.inputSchema.properties?.mimeType).toMatchObject({
      enum: expect.arrayContaining(["application/pdf", "image/png"]),
    });

    const { text } = await upload();
    expect(JSON.parse(text)).toEqual({
      expenseId: "expense", status: "processing", workflowId: "workflow",
    });
    const [[fileKey, file, options]] = put.mock.calls;
    expect(await file.text()).toBe("%PDF-1.4\n");
    expect(options.httpMetadata.contentType).toBe("application/pdf");
    expect(expenses.createExpenseForUpload).toHaveBeenCalledWith(db, {
      userId: "owner",
      file: { fileKey, fileName: "receipt.pdf", fileSize: 9, fileType: "application/pdf" },
    });
    expect(start).toHaveBeenCalledWith({ params: { expenseId: "expense", userId: "owner" } });
    expect(expenses.updateExpenseWorkflowId).toHaveBeenCalledWith(db, "expense", "workflow");
    expect(put.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(expenses.createExpenseForUpload).mock.invocationCallOrder[0],
    );
    expect(vi.mocked(expenses.createExpenseForUpload).mock.invocationCallOrder[0]).toBeLessThan(
      start.mock.invocationCallOrder[0],
    );
  });

  it("accepts an image receipt through the same tool", async () => {
    const jpeg = {
      filename: "receipt.jpg",
      mimeType: "image/jpeg",
      base64: btoa("\xff\xd8\xff"),
    };
    expect((await upload(jpeg)).isError).toBeFalsy();
    expect(put.mock.calls[0][2].httpMetadata.contentType).toBe("image/jpeg");
  });

  it.each([
    { base64: "not base64!" },
    { base64: btoa("not a PDF") },
    { mimeType: "text/plain" },
    { base64: "A".repeat(4 * Math.ceil(MAX_RECEIPT_SIZE / 3) + 4) },
  ])("does not store invalid input (%#)", async (overrides) => {
    expect((await upload(overrides)).isError).toBe(true);
    expect(put).not.toHaveBeenCalled();
    expect(expenses.createExpenseForUpload).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("does not create an expense if storing the receipt fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    put.mockRejectedValue(new Error("private storage error"));
    const result = await upload();
    expect(result).toEqual({ isError: true, text: "We couldn't upload this receipt. Please try again." });
    expect(expenses.createExpenseForUpload).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("removes the stored receipt if inserting the expense fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(expenses.createExpenseForUpload).mockRejectedValue(new Error("private database error"));
    expect((await upload()).isError).toBe(true);
    expect(remove).toHaveBeenCalledWith(put.mock.calls[0][0]);
    expect(start).not.toHaveBeenCalled();
  });

  it("retains the receipt and returns a retryable expense if scheduling fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    start.mockRejectedValue(new Error("private workflow error"));
    const { text } = await upload();
    expect(JSON.parse(text)).toMatchObject({ expenseId: "expense", status: "failed" });
    expect(expenses.completeExpenseReceiptProcessing)
      .toHaveBeenCalledWith(db, "expense", "owner", null, "failed", expect.any(String));
    expect(remove).not.toHaveBeenCalled();
    expect(text).not.toContain("private workflow error");
  });

  it("returns the saved expense if scheduling and the status update both fail", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    start.mockRejectedValue(new Error("private workflow error"));
    vi.mocked(expenses.completeExpenseReceiptProcessing).mockRejectedValue(new Error("private database error"));
    const { isError, text } = await upload();
    expect(isError).toBeFalsy();
    expect(JSON.parse(text)).toEqual({
      expenseId: "expense",
      error: "Receipt saved, but processing could not be confirmed. Check the expense before retrying.",
    });
    expect(remove).not.toHaveBeenCalled();
  });
});
