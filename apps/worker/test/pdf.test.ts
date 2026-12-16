import { expect, it } from "vitest";
import { extractTextFromPdf } from "../src/ai/pdf.js";

function makePdf(pages: string[]): ArrayBuffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  pages.forEach((text, index) => {
    const content = text ? `BT /F1 16 Tf 25 150 Td (${text}) Tj ET` : "";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  });
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf).buffer;
}

it("extracts receipt text from every page in order", async () => {
  await expect(extractTextFromPdf(makePdf(["Test Coffee", "Total $12.34"])))
    .resolves.toBe("Test Coffee\nTotal $12.34");
});

it("rejects PDFs without readable text", async () => {
  await expect(extractTextFromPdf(makePdf([""]))).rejects.toThrow("no readable text");
});

it("rejects a document over the page limit before extracting its text", async () => {
  await expect(extractTextFromPdf(makePdf(Array(26).fill("Receipt")))).rejects.toThrow("page limit");
});

it("reports corrupt documents without including their contents", async () => {
  const bytes = new TextEncoder().encode("%PDF-1.4\nprivate document details").buffer;
  await expect(extractTextFromPdf(bytes)).rejects.toThrow(/^Receipt PDF could not be opened$/);
});
