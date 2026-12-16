import { describe, expect, it, vi } from "vitest";
import { extractTextFromImage, RECEIPT_OCR_MODEL } from "../src/ai/ocr.js";

function mockAi(run: ReturnType<typeof vi.fn>) {
  return { run } as unknown as Ai;
}

describe("receipt OCR", () => {
  it("sends the image to the supported vision model and returns text", async () => {
    const run = vi
      .fn()
      .mockResolvedValue({ response: "  Store receipt\nTotal $12.00  " });
    await expect(
      extractTextFromImage(mockAi(run), "aW1hZ2U=", "image/png"),
    ).resolves.toBe("Store receipt\nTotal $12.00");
    expect(run).toHaveBeenCalledWith(
      RECEIPT_OCR_MODEL,
      expect.objectContaining({
        messages: [
          {
            role: "user",
            content: [
              expect.objectContaining({ type: "text" }),
              {
                type: "image_url",
                image_url: { url: "data:image/png;base64,aW1hZ2U=" },
              },
            ],
          },
        ],
      }),
    );
    expect(RECEIPT_OCR_MODEL).toBe("@cf/google/gemma-4-26b-a4b-it");
  });

  it("reports access errors without exposing provider content", async () => {
    const run = vi
      .fn()
      .mockRejectedValue(new Error("403 account not allowed: private receipt"));
    await expect(
      extractTextFromImage(mockAi(run), "secret", "image/png"),
    ).rejects.toThrow(
      "Receipt AI ocr failed for @cf/google/gemma-4-26b-a4b-it (access denied)",
    );
  });

  it("reads the chat completion response returned by Gemma 4", async () => {
    const run = vi.fn().mockResolvedValue({
      choices: [{ message: { content: "Receipt total $12.00" } }],
    });
    await expect(
      extractTextFromImage(mockAi(run), "secret", "image/png"),
    ).resolves.toBe("Receipt total $12.00");
    expect(run).toHaveBeenCalledWith(
      RECEIPT_OCR_MODEL,
      expect.objectContaining({
        chat_template_kwargs: { enable_thinking: false },
      }),
    );
  });

  it("fails on an empty response instead of persisting an empty receipt", async () => {
    const run = vi.fn().mockResolvedValue({ response: "  " });
    await expect(
      extractTextFromImage(mockAi(run), "secret", "image/png"),
    ).rejects.toThrow("(empty response)");
  });
});
