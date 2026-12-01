"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { downloadClosingDocument } from "@/lib/data/adapters/transaction-workspace";
import { assetPath } from "@/lib/routes";
import type { ClosingDocument, ClosingDocumentVersion } from "@/lib/transactions/document-center-domain";
import { reviewTimestamp } from "./workspace-state";

const versionStatuses = {
  accepted: "Included at closing",
  draft: "Draft",
  returned: "Returned",
  submitted: "In closing packet",
  superseded: "Previous",
} satisfies Record<ClosingDocumentVersion["status"], string>;

export function closingDocumentVersionLabel(version: ClosingDocumentVersion): string {
  return `Version ${version.versionNumber} · ${versionStatuses[version.status]}`;
}

export function ClosingDocumentDownload({ transactionId, version, previewFile }: {
  transactionId: string;
  version: ClosingDocumentVersion;
  previewFile?: Blob;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function download() {
    setBusy(true);
    setFailed(false);
    try {
      const url = URL.createObjectURL(previewFile ?? await downloadClosingDocument(transactionId, version.id));
      const link = document.createElement("a");
      link.href = url;
      link.download = version.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={`Download ${version.filename}, version ${version.versionNumber}`} onClick={() => void download()}>
        <Download aria-hidden />{busy ? "Downloading…" : "Download"}
      </Button>
      {failed && <p role="alert" className="px-2 text-xs text-destructive">Download failed. Try again.</p>}
    </div>
  );
}

function PdfPage({ pdf, pageNumber, label }: { pdf: PDFDocumentProxy; pageNumber: number; label: string }) {
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    if (!container.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const surface = canvas.current;
    if (!surface || width < 1) return;
    let cancelled = false;
    let render: RenderTask | undefined;
    void pdf.getPage(pageNumber).then(async page => {
      if (cancelled) return;
      const dimensions = page.getViewport({ scale: 1 });
      const fit = width * Math.min(window.devicePixelRatio || 1, 2) / dimensions.width;
      const scale = Math.min(fit, 3000 / dimensions.width, 4000 / dimensions.height);
      const viewport = page.getViewport({ scale });
      surface.width = Math.max(1, Math.floor(viewport.width));
      surface.height = Math.max(1, Math.floor(viewport.height));
      render = page.render({ canvas: surface, viewport });
      await render.promise;
      if (!cancelled) setStatus("ready");
    }).catch(() => {
      if (!cancelled) setStatus("failed");
    });
    return () => {
      cancelled = true;
      render?.cancel();
    };
  }, [pdf, pageNumber, width]);

  return (
    <div className="min-w-0 bg-muted p-2" ref={container}>
      {status === "loading" && <div role="status"><span className="sr-only">Rendering page {pageNumber}</span><Skeleton className="h-72 w-full" /></div>}
      {status === "failed" && <p className="p-3 text-sm text-muted-foreground" role="alert">This page could not render. Download the PDF to review it.</p>}
      <canvas ref={canvas} hidden={status !== "ready"} role="img" aria-label={`${label}, page ${pageNumber} of ${pdf.numPages}`} className="h-auto w-full bg-white shadow-sm" />
    </div>
  );
}

function DocumentPane({ transactionId, version }: { transactionId: string; version: ClosingDocumentVersion }) {
  const [result, setResult] = useState<{ pdf: PDFDocumentProxy } | { imageUrl: string } | { failed: true } | null>(null);
  const [file, setFile] = useState<Blob>();
  const [pageNumber, setPageNumber] = useState(1);
  const contentType = version.contentType ?? "application/pdf";
  useEffect(() => {
    const controller = new AbortController();
    let task: PDFDocumentLoadingTask | undefined;
    let imageUrl: string | undefined;
    async function load() {
      const request = downloadClosingDocument(transactionId, version.id, controller.signal);
      if (contentType !== "application/pdf") {
        const image = await request;
        if (controller.signal.aborted) return;
        if (image.type !== contentType) throw new Error("Unexpected document format");
        imageUrl = URL.createObjectURL(image);
        setFile(image);
        setResult({ imageUrl });
        return;
      }
      const [viewer, blob] = await Promise.all([import("pdfjs-dist"), request]);
      if (blob.type !== "application/pdf") throw new Error("Unexpected document format");
      if (controller.signal.aborted) return;
      setFile(blob);
      const data = new Uint8Array(await blob.arrayBuffer());
      if (controller.signal.aborted) return;
      const assets = `${assetPath(`/pdfjs/${viewer.version}`)}/`;
      viewer.GlobalWorkerOptions.workerSrc = `${assets}pdf.worker.min.js`;
      task = viewer.getDocument({
        data,
        cMapUrl: `${assets}cmaps/`,
        cMapPacked: true,
        iccUrl: `${assets}iccs/`,
        standardFontDataUrl: `${assets}standard_fonts/`,
        wasmUrl: `${assets}wasm/`,
        useWorkerFetch: true,
        enableXfa: false,
        maxImageSize: 100_000_000,
        canvasMaxAreaInBytes: 64 * 1024 * 1024,
      });
      const pdf = await task.promise;
      if (!controller.signal.aborted) setResult({ pdf });
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setResult({ failed: true });
    });
    return () => {
      controller.abort();
      void task?.destroy().catch(() => { /* The worker may already have exited. */ });
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [contentType, transactionId, version.id]);

  const label = closingDocumentVersionLabel(version);
  return (
    <section aria-label={label} className="min-w-0 overflow-hidden rounded-panel border border-border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border p-3">
        <div className="min-w-0 flex-1 basis-44">
          <Badge variant={version.status === "accepted" ? "default" : "outline"}>{label}</Badge>
          <p className="mt-2 truncate text-sm font-medium" title={version.filename}>{version.filename}</p>
          <p className="mt-1 truncate text-xs text-muted-foreground">{version.uploadedByName} · {reviewTimestamp(version.uploadedAt)}</p>
        </div>
        <ClosingDocumentDownload transactionId={transactionId} version={version} previewFile={file} />
      </div>
      {result && "pdf" in result ? (
        <>
          <div className="flex min-h-[3.25rem] flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
            <p className="text-xs tabular text-muted-foreground" aria-live="polite">Page {pageNumber} of {result.pdf.numPages}</p>
            {result.pdf.numPages > 1 && (
              <div className="flex gap-1">
                <Button type="button" size="icon" variant="outline" className="h-9 w-9" aria-label={`Previous page of version ${version.versionNumber}`} disabled={pageNumber === 1} onClick={() => setPageNumber(page => page - 1)}><ChevronLeft aria-hidden /></Button>
                <Button type="button" size="icon" variant="outline" className="h-9 w-9" aria-label={`Next page of version ${version.versionNumber}`} disabled={pageNumber === result.pdf.numPages} onClick={() => setPageNumber(page => page + 1)}><ChevronRight aria-hidden /></Button>
              </div>
            )}
          </div>
          <PdfPage key={pageNumber} pdf={result.pdf} pageNumber={pageNumber} label={label} />
        </>
      ) : result && "imageUrl" in result ? (
        <>
          <p className="flex min-h-[3.25rem] items-center border-b border-border px-3 py-2 text-xs text-muted-foreground">{contentType === "image/png" ? "PNG image" : "JPEG image"}</p>
          <div className="bg-muted p-2">
            {/* Private raster bytes are served through the authorized download route. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={result.imageUrl} alt={`${version.filename} · ${label}`} onError={() => setResult({ failed: true })} className="mx-auto block h-auto max-h-[65dvh] max-w-full object-contain shadow-sm" />
          </div>
        </>
      ) : result ? (
        <p role="alert" className="p-4 text-sm text-muted-foreground">The preview could not load. Download the file to open it.</p>
      ) : (
        <div className="p-3" role="status"><span className="sr-only">Loading document</span><Skeleton className="h-72 w-full" /></div>
      )}
    </section>
  );
}

export function ClosingDocumentPreview({ transactionId, document, versionId, compare, onClose }: {
  transactionId: string;
  document: ClosingDocument;
  versionId: string;
  compare: boolean;
  onClose: () => void;
}) {
  const [rightId, setRightId] = useState(versionId);
  const [leftId, setLeftId] = useState(() => {
    const others = document.versions.filter(version => version.id !== versionId);
    return others.find(version => version.status === "returned")?.id ?? others[0]?.id;
  });
  const id = useId();
  const right = document.versions.find(version => version.id === rightId);
  const left = compare ? document.versions.find(version => version.id === leftId) : undefined;
  if (!right) return null;
  const feedback = [left, right].filter((version): version is ClosingDocumentVersion => Boolean(version?.returnReason));

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent
        className={`flex max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] flex-col gap-0 overflow-hidden p-0 ${left ? "max-w-6xl" : "max-w-3xl"}`}
        focusFallback={() => window.document.getElementById("document-center")}
      >
        <DialogHeader className="border-b border-border p-4 pr-12 sm:p-5 sm:pr-12">
          <DialogTitle>{left ? "Compare document versions" : "View document"}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{document.title}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto bg-tint/40 p-3 [scrollbar-gutter:stable] sm:p-5">
          {feedback.length > 0 && (
            <section aria-label="Broker feedback" className="mb-3 grid gap-2 rounded-panel border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm">
              {feedback.map(version => (
                <div key={version.id}>
                  <p className="text-xs font-semibold">Broker feedback · Version {version.versionNumber}</p>
                  <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{version.returnReason}</p>
                </div>
              ))}
            </section>
          )}
          {left && (
            <div className="mb-3 grid gap-3 md:grid-cols-2">
              {([
                { side: "left", value: left.id, exclude: right.id, change: setLeftId },
                { side: "right", value: right.id, exclude: left.id, change: setRightId },
              ] as const).map(({ side, value, exclude, change }) => (
                <div key={side} className="grid min-w-0 gap-1.5">
                  <Label htmlFor={`${id}-${side}`}>{side === "left" ? "Earlier or returned version" : "Version to review"}</Label>
                  <select
                    id={`${id}-${side}`}
                    value={value}
                    className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onChange={event => change(event.target.value)}
                  >
                    {document.versions.filter(version => version.id !== exclude).map(version => (
                      <option key={version.id} value={version.id}>{closingDocumentVersionLabel(version)}</option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          )}
          <div className={left ? "grid gap-3 md:grid-cols-2" : "grid"}>
            {left && <DocumentPane key={`${transactionId}-${left.id}`} transactionId={transactionId} version={left} />}
            <DocumentPane key={`${transactionId}-${right.id}`} transactionId={transactionId} version={right} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
