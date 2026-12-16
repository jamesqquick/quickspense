import { describe, expect, it, vi } from "vitest";
import {
  extractStructuredData,
  RECEIPT_EXTRACTION_MODEL,
} from "../src/ai/extract.js";

function mockAi(run: ReturnType<typeof vi.fn>) {
  return { run } as unknown as Ai;
}

describe("receipt extraction", () => {
  it("parses Gemma chat completion JSON", async () => {
    const run = vi.fn().mockResolvedValue({
      choices: [
        {
          message: {
            content: '{"merchant":"Aldi","total":12.5,"currency":"USD"}',
          },
        },
      ],
    });
    await expect(
      extractStructuredData(mockAi(run), "Aldi Total $12.50"),
    ).resolves.toMatchObject({
      merchant: "Aldi",
      total: 12.5,
      currency: "USD",
    });
    expect(run).toHaveBeenCalledWith(
      RECEIPT_EXTRACTION_MODEL,
      expect.objectContaining({
        chat_template_kwargs: { enable_thinking: false },
      }),
    );
    expect(RECEIPT_EXTRACTION_MODEL).toBe("@cf/google/gemma-4-26b-a4b-it");
  });

  it("rejects invalid JSON instead of saving empty fields", async () => {
    const run = vi.fn().mockResolvedValue({ response: "unparseable" });
    await expect(extractStructuredData(mockAi(run), "receipt")).rejects.toThrow(
      "Receipt extraction returned invalid JSON",
    );
  });

  it("reports provider failures without logging receipt contents", async () => {
    const run = vi
      .fn()
      .mockRejectedValue(new Error("5028 model deprecated: private text"));
    await expect(
      extractStructuredData(mockAi(run), "private text"),
    ).rejects.toThrow(
      "Receipt AI extract failed for @cf/google/gemma-4-26b-a4b-it (model unavailable)",
    );
  });
});
