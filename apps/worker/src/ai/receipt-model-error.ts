/** Keep provider diagnostics useful without logging receipt contents or image data. */
export class ReceiptModelError extends Error {
  constructor(stage: string, model: string, cause: unknown) {
    const message =
      cause instanceof Error
        ? cause.message
        : typeof cause === "string"
          ? cause
          : "";
    const reason = /not allowed|forbidden|access denied|403/i.test(message)
      ? "access denied"
      : /deprecated|no such model|invalid model|404|410/i.test(message)
        ? "model unavailable"
        : /rate limit|capacity|429/i.test(message)
          ? "rate or capacity limit"
          : /empty (ocr|model) response/i.test(message)
            ? "empty response"
            : "provider error";
    super(`Receipt AI ${stage} failed for ${model} (${reason})`);
    this.name = "ReceiptModelError";
  }
}
