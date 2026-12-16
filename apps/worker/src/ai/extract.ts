import { ReceiptModelError } from "./receipt-model-error.js";

export const RECEIPT_EXTRACTION_MODEL = "@cf/google/gemma-4-26b-a4b-it";

export type ExtractedData = {
  merchant: string | null;
  total: number | null;
  subtotal: number | null;
  tax: number | null;
  tip: number | null;
  currency: string | null;
  date: string | null;
  category: string | null;
};

const EXTRACTION_PROMPT = `You are a receipt parser. Given the OCR text from a receipt, extract the following fields as JSON:

{
  "merchant": "store/restaurant name",
  "total": total amount as a number (e.g., 42.50),
  "subtotal": subtotal before tax as a number or null,
  "tax": tax amount as a number or null,
  "tip": tip amount as a number or null,
  "currency": "USD" or other 3-letter code,
  "date": "YYYY-MM-DD" format or null,
  "category": best guess from these categories: "Food & Dining", "Groceries", "Transportation", "Shopping", "Entertainment", "Healthcare", "Utilities", "Housing", "Insurance", "Education", "Personal Care", "Travel", "Subscriptions", "Gifts & Donations", "Automotive", "Home & Garden", "Pets", "Office & Business", "Taxes & Fees", "Other"
}

Rules:
- Output ONLY valid JSON, no other text
- Use null for fields you cannot determine
- Monetary values should be plain numbers (not strings)
- Date must be YYYY-MM-DD format
- If you can't determine the currency, use "USD"`;

export async function extractStructuredData(
  ai: Ai,
  ocrText: string,
): Promise<ExtractedData> {
  let raw: string;
  try {
    const response = (await ai.run(RECEIPT_EXTRACTION_MODEL, {
      messages: [
        { role: "system", content: EXTRACTION_PROMPT },
        { role: "user", content: ocrText },
      ],
      max_tokens: 512,
      chat_template_kwargs: { enable_thinking: false },
    })) as {
      response?: string;
      choices?: { message?: { content?: string | null } }[];
    };
    raw = response.choices?.[0]?.message?.content ?? response.response ?? "";
    if (!raw.trim()) throw new Error("Empty model response");
  } catch (error) {
    throw new ReceiptModelError("extract", RECEIPT_EXTRACTION_MODEL, error);
  }

  // Try to extract JSON from the response
  let parsed: Record<string, unknown>;
  try {
    // Try direct parse first
    parsed = JSON.parse(raw);
  } catch {
    // Try to find JSON in the response
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        parsed = JSON.parse(jsonMatch[0]);
      } catch {
        throw new Error("Receipt extraction returned invalid JSON");
      }
    } else {
      throw new Error("Receipt extraction returned invalid JSON");
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Receipt extraction returned invalid JSON");
  }

  return {
    merchant: typeof parsed.merchant === "string" ? parsed.merchant : null,
    total: typeof parsed.total === "number" ? parsed.total : null,
    subtotal: typeof parsed.subtotal === "number" ? parsed.subtotal : null,
    tax: typeof parsed.tax === "number" ? parsed.tax : null,
    tip: typeof parsed.tip === "number" ? parsed.tip : null,
    currency: typeof parsed.currency === "string" ? parsed.currency : null,
    date: typeof parsed.date === "string" ? parsed.date : null,
    category: typeof parsed.category === "string" ? parsed.category : null,
  };
}

/** Convert dollar amount to cents (integer) */
function toCents(amount: number | null): number | null {
  if (amount === null) return null;
  return Math.round(amount * 100);
}

/** Normalize date to YYYY-MM-DD */
function normalizeDate(dateStr: string | null): string | null {
  if (!dateStr) return null;
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return null;
    return d.toISOString().split("T")[0];
  } catch {
    return null;
  }
}

/** Title-case a merchant name */
function normalizeMerchant(merchant: string | null): string | null {
  if (!merchant) return null;
  return merchant
    .trim()
    .replace(
      /\w\S*/g,
      (txt) => txt.charAt(0).toUpperCase() + txt.substring(1).toLowerCase(),
    );
}

export function normalizeExtractedData(data: ExtractedData) {
  return {
    merchant: normalizeMerchant(data.merchant),
    totalAmount: toCents(data.total),
    subtotalAmount: toCents(data.subtotal),
    taxAmount: toCents(data.tax),
    tipAmount: toCents(data.tip),
    currency: data.currency?.toUpperCase().slice(0, 3) || "USD",
    purchaseDate: normalizeDate(data.date),
    suggestedCategory: data.category,
  };
}
