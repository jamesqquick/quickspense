import { ReceiptModelError } from "./receipt-model-error.js";

export const RECEIPT_OCR_MODEL = "@cf/google/gemma-4-26b-a4b-it";

/** Extract raw text from a receipt image using Workers AI vision. */
export async function extractTextFromImage(
  ai: Ai,
  imageBase64: string,
  mimeType: string,
): Promise<string> {
  try {
    const response = (await ai.run(RECEIPT_OCR_MODEL, {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Extract all text from this receipt image. Include every line of text exactly as it appears. Output only the extracted text, nothing else.",
            },
            {
              type: "image_url",
              image_url: {
                url: `data:${mimeType};base64,${imageBase64}`,
              },
            },
          ],
        },
      ],
      max_tokens: 2048,
      chat_template_kwargs: { enable_thinking: false },
    })) as {
      response?: string;
      choices?: { message?: { content?: string | null } }[];
    };

    const text = (
      response.choices?.[0]?.message?.content ?? response.response
    )?.trim();
    if (!text) throw new Error("Empty OCR response");
    return text;
  } catch (error) {
    throw new ReceiptModelError("ocr", RECEIPT_OCR_MODEL, error);
  }
}
