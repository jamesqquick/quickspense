import { z } from "zod";
import { ValidationError } from "./errors.js";

export const PDF_RECEIPT_TYPE = "application/pdf";
export const MAX_RECEIPT_SIZE = 10 * 1024 * 1024;
export const MAX_RECEIPT_PDF_PAGES = 25;

const receiptTypes = ["image/jpeg", "image/png", "image/webp", PDF_RECEIPT_TYPE] as const;
const receiptTypeSchema = z.enum(receiptTypes);

export const RECEIPT_FILE_ACCEPT = [...receiptTypes, ".pdf"].join(",");
export const RECEIPT_FORMATS = "JPEG, PNG, WebP, or PDF";
export const RECEIPT_START_ERROR = "We couldn't start receipt processing. Try again.";

export const uploadReceiptSchema = z.object({
  filename: z.string().trim().min(1).max(255).describe("Original file name"),
  mimeType: receiptTypeSchema.describe("Receipt MIME type"),
  base64: z.string().min(1).max(4 * Math.ceil(MAX_RECEIPT_SIZE / 3))
    .describe("Standard base64 file bytes, without a data URL prefix. Maximum decoded size: 10 MiB."),
});

function getReceiptType(file: File) {
  if ((!file.type || file.type === "application/octet-stream") && /\.pdf$/i.test(file.name)) {
    return PDF_RECEIPT_TYPE;
  }
  return receiptTypeSchema.safeParse(file.type).data;
}

export function getReceiptFileError(file: File): string | null {
  if (!getReceiptType(file)) return `File must be ${RECEIPT_FORMATS}.`;
  if (file.size === 0) return "The receipt file is empty.";
  if (file.size > MAX_RECEIPT_SIZE) return "File must be 10 MiB or smaller.";
  return null;
}

export async function validateReceiptFile(file: File) {
  const error = getReceiptFileError(file);
  if (error) throw new ValidationError(error);

  const type = getReceiptType(file)!;
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const matches = (signature: number[], offset = 0) =>
    signature.every((byte, index) => header[offset + index] === byte);
  const validSignature = {
    "image/jpeg": () => matches([0xff, 0xd8, 0xff]),
    "image/png": () => matches([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    "image/webp": () => matches([0x52, 0x49, 0x46, 0x46]) && matches([0x57, 0x45, 0x42, 0x50], 8),
    [PDF_RECEIPT_TYPE]: () => matches([0x25, 0x50, 0x44, 0x46, 0x2d]),
  };
  if (!validSignature[type]()) {
    throw new ValidationError("The receipt contents don't match its file type.");
  }
  return type;
}
