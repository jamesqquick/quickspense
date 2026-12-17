import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

type Props = {
  url: string;
  fileName: string;
};

export function PdfReceiptPreview({ url, fileName }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | undefined;

    async function load() {
      const [{ getDocument, GlobalWorkerOptions }, { default: workerUrl }] = await Promise.all([
        import("pdfjs-dist/legacy/build/pdf.mjs"),
        import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
      ]);
      if (cancelled) return;

      GlobalWorkerOptions.workerSrc = workerUrl;
      loadingTask = getDocument({
        url,
        cMapUrl: "/pdfjs/cmaps/",
        iccUrl: "/pdfjs/iccs/",
        standardFontDataUrl: "/pdfjs/standard_fonts/",
        wasmUrl: "/pdfjs/wasm/",
        enableXfa: false,
        stopAtErrors: true,
        canvasMaxAreaInBytes: 16 * 1024 * 1024,
      });
      const document = await loadingTask.promise;
      if (!cancelled) setPdf(document);
    }

    void load().catch(() => {
      if (!cancelled) setStatus("error");
    });

    return () => {
      cancelled = true;
      void loadingTask?.destroy().catch(() => {});
    };
  }, [url]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!pdf || !canvas) return;

    let cancelled = false;
    let renderTask: RenderTask | undefined;

    async function render(document: PDFDocumentProxy, target: HTMLCanvasElement) {
      const page = await document.getPage(pageNumber);
      if (cancelled) return;

      const size = page.getViewport({ scale: 1 });
      // Keep long receipts sharp without allocating oversized canvases on mobile.
      const scale = Math.min(1600 / size.width, 2560 / size.height);
      const viewport = page.getViewport({ scale });
      target.width = Math.max(1, Math.ceil(viewport.width));
      target.height = Math.max(1, Math.ceil(viewport.height));
      renderTask = page.render({ canvas: target, viewport });
      await renderTask.promise;
      page.cleanup();
      if (!cancelled) setStatus("ready");
    }

    void render(pdf, canvas).catch(() => {
      if (!cancelled) setStatus("error");
    });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdf, pageNumber]);

  function changePage(offset: number) {
    setStatus("loading");
    setPageNumber(pageNumber + offset);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button asChild variant="outline">
          <a href={url} download={fileName}>Download receipt PDF</a>
        </Button>
        {pdf && pdf.numPages > 1 && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-11"
              aria-label="Previous page"
              disabled={pageNumber === 1}
              onClick={() => changePage(-1)}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <span className="text-sm tabular-nums text-slate-300" aria-live="polite">
              Page {pageNumber} of {pdf.numPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-11"
              aria-label="Next page"
              disabled={pageNumber === pdf.numPages}
              onClick={() => changePage(1)}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
      <div className="grid">
        <canvas
          ref={canvasRef}
          height={0}
          role="img"
          aria-label={`Receipt PDF, page ${pageNumber}`}
          hidden={status === "error"}
          className={`col-start-1 row-start-1 w-full max-h-[60vh] lg:max-h-none object-contain rounded-2xl border border-white/10 bg-black/20 ${
            status === "ready" ? "" : "invisible"
          }`}
        />
        <p
          role="status"
          hidden={status === "ready"}
          className="col-start-1 row-start-1 self-start rounded-2xl border border-white/10 bg-black/20 p-4 text-sm text-slate-300"
        >
          {status === "loading"
            ? "Loading receipt preview…"
            : "Preview unavailable. Download the PDF to view the receipt."}
        </p>
      </div>
    </div>
  );
}
