import { MAX_RECEIPT_PDF_PAGES } from "@quickspense/domain";
import { extractText, getDocumentProxy } from "unpdf";

const MAX_PDF_TEXT_LENGTH = 100_000;

export class ReceiptPdfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReceiptPdfError";
  }
}

export async function extractTextFromPdf(bytes: ArrayBuffer): Promise<string> {
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes), {
      verbosity: 0,
      maxImageSize: 16_777_216,
      useWorkerFetch: false,
    });
    try {
      if (pdf.numPages > MAX_RECEIPT_PDF_PAGES) {
        throw new ReceiptPdfError("Receipt PDF exceeds the page limit");
      }

      // Process one page at a time to bound memory and the serialized step output.
      let text = "";
      for (let page = 1; page <= pdf.numPages; page++) {
        const result = await extractText(pdf, { pages: [page], mergePages: true });
        text += `${result.text}\n`;
        if (text.length > MAX_PDF_TEXT_LENGTH) {
          throw new ReceiptPdfError("Receipt PDF exceeds the text limit");
        }
      }
      if (!text.trim()) throw new ReceiptPdfError("Receipt PDF has no readable text");
      return text.trim();
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch (error) {
    if (error instanceof ReceiptPdfError) throw error;
    throw new ReceiptPdfError("Receipt PDF could not be opened");
  }
}
