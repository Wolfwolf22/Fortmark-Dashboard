"use client";

import { useId, useRef, useState } from "react";
import { ArrowDown, Columns2, Eye, FileText, Files, Plus, RotateCcw, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { IconWell } from "@/components/ui/icon-well";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { uploadClosingDocument } from "@/lib/data/adapters/transaction-workspace";
import { MAX_TRANSACTION_ATTACHMENT_BYTES } from "@/lib/transactions/attachment-format";
import { MAX_CLOSING_DOCUMENTS, MAX_CLOSING_DOCUMENT_VERSIONS, type ClosingDocument, type ClosingDocumentVersion, type DocumentCenter, type DocumentVersionUploadInput } from "@/lib/transactions/document-center-domain";
import { ClosingDocumentDownload, ClosingDocumentPreview, closingDocumentVersionLabel } from "./closing-document-preview";
import { reviewTimestamp, transactionFailure, transactionWriteUncertain } from "./workspace-state";

export type DocumentReturnSelection = { documentTitle: string; versionId: string; versionNumber: number };
export type ChecklistDocumentTarget = { itemId: string; itemLabel: string; attachmentId?: string };
type UploadTarget = { document?: ClosingDocument; expectedUpdatedAt: string };
type PreviewSelection = { documentId: string; versionId: string; compare: boolean };

function uploadFailure(error: unknown, checklistFile: boolean): string {
  const code = (error as { code?: string } | null)?.code;
  if (code === "invalid_attachment") return checklistFile ? "Choose a valid PDF, JPEG or PNG that differs from the current version." : "Choose a valid PDF that differs from the current version.";
  if (code === "file_too_large") return "Choose a file of 4 MB or less.";
  if (code === "attachment_limit") return "This transaction or document has reached its file limit.";
  if (code === "document_center_not_available") return "Uploads are unavailable in the current review or transaction stage.";
  if (code === "attachment_not_configured" || code === "attachment_unavailable") return "Private file storage is currently unavailable. Your selected file is still here.";
  return transactionFailure(error);
}

function DocumentUploadDialog({ transactionId, target, currentDocument, updatedAt, canUpload, onClose, onSaved, onRefresh }: {
  transactionId: string;
  target: UploadTarget;
  currentDocument: ClosingDocument | undefined;
  updatedAt: string;
  canUpload: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
  onRefresh: () => void;
}) {
  const inputId = useId();
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(target.expectedUpdatedAt);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<DocumentVersionUploadInput | null>(null);
  const writing = useRef(false);
  const replacement = Boolean(target.document);
  const checklistFile = Boolean(target.document?.checklistItemId);
  const supportedFilename = checklistFile ? /\.(pdf|jpe?g|png)$/i : /\.pdf$/i;
  const acceptableFileTypes = checklistFile ? ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" : ".pdf,application/pdf";
  const stale = expectedUpdatedAt !== updatedAt;
  const canUploadTarget = canUpload && (replacement ? Boolean(currentDocument && currentDocument.versions.length < MAX_CLOSING_DOCUMENT_VERSIONS) : true);
  const canSave = Boolean(canUploadTarget && !stale && file && (replacement || title.trim()));
  const currentVersion = currentDocument?.versions[0];

  async function submit(retry = false) {
    if (writing.current || !file || (retry ? !uncertain || !attempt.current : !canSave || uncertain)) return;
    const base = { requestId: crypto.randomUUID(), expectedUpdatedAt };
    const input = retry && attempt.current ? attempt.current
      : target.document ? { ...base, documentId: target.document.id } : { ...base, title: title.trim() };
    attempt.current = input;
    writing.current = true;
    setBusy(true);
    setError(null);
    try {
      await uploadClosingDocument(transactionId, input, file);
      onSaved(checklistFile ? "Replacement saved. The checklist now links to this version." : replacement ? "Replacement saved for the next submission." : "PDF saved to this transaction.");
    } catch (failure) {
      setError(uploadFailure(failure, checklistFile));
      setUncertain(transactionWriteUncertain(failure));
    } finally {
      writing.current = false;
      setBusy(false);
      onRefresh();
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy && !uncertain) onClose(); }}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto"
        hideClose={busy || uncertain}
        focusFallback={() => document.getElementById("document-center")}
        onEscapeKeyDown={event => { if (busy || uncertain) event.preventDefault(); }}
        onInteractOutside={event => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{checklistFile ? "Replace checklist file" : replacement ? "Upload replacement PDF" : "Upload closing document"}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {checklistFile ? `${target.document?.checklistItemLabel ?? target.document?.title}. This version will also update the checklist link.` : target.document ? `${target.document.title}. Earlier versions remain available for review.` : "Add a PDF to this transaction’s private closing packet."}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
          {!replacement && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${inputId}-title`}>Document name</Label>
              <Input id={`${inputId}-title`} placeholder="Closing statement" value={title} onChange={event => setTitle(event.target.value)} maxLength={120} required disabled={busy || uncertain} />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor={`${inputId}-file`}>{checklistFile ? "Replacement file" : "PDF file"}</Label>
            <Input
              id={`${inputId}-file`}
              type="file"
              accept={acceptableFileTypes}
              required
              aria-describedby={`${inputId}-limits`}
              disabled={busy || uncertain}
              className="h-auto min-h-11 max-w-full py-2 text-xs file:mr-3 file:rounded-md file:border-0 file:bg-tint file:px-2 file:py-1 file:text-xs file:font-semibold"
              onChange={event => {
                const selected = event.target.files?.[0];
                setError(null);
                if (!selected?.size || selected.size > MAX_TRANSACTION_ATTACHMENT_BYTES || !supportedFilename.test(selected.name)) {
                  if (selected) setError(checklistFile ? "Choose a non-empty PDF, JPEG or PNG of 4 MB or less." : "Choose a non-empty PDF of 4 MB or less.");
                  event.target.value = "";
                  setFile(null);
                  return;
                }
                setFile(selected);
              }}
            />
            <p id={`${inputId}-limits`} className="text-xs text-muted-foreground">{checklistFile ? "PDF, JPEG or PNG" : "PDF only"} · Up to 4 MB</p>
          </div>
          {stale && !uncertain && (
            <div className="space-y-2 rounded-panel border border-border bg-tint p-3 text-sm">
              <p role="alert">The transaction changed while this window was open.</p>
              {currentVersion && <p className="[overflow-wrap:anywhere]">Latest version is {currentVersion.filename} · {closingDocumentVersionLabel(currentVersion)}.</p>}
              <Button type="button" variant="outline" size="sm" disabled={!canUploadTarget || busy} onClick={() => {
                setExpectedUpdatedAt(updatedAt);
                setError(null);
              }}>Continue with current transaction</Button>
            </div>
          )}
          {uncertain && <p role="status" className="text-sm text-muted-foreground">The upload result is unconfirmed. Check the save result to retry the same upload.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{uncertain ? "Dismiss" : "Cancel"}</Button>
            {uncertain ? (
              <Button type="button" disabled={busy} onClick={() => void submit(true)}>{busy ? "Checking…" : "Check save result"}</Button>
            ) : (
              <Button type="submit" disabled={busy || !canSave}><Upload aria-hidden />{busy ? "Uploading…" : checklistFile ? "Upload replacement" : "Upload PDF"}</Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function VersionMetadata({ version, showFilename = true }: { version: ClosingDocumentVersion; showFilename?: boolean }) {
  const size = version.sizeBytes < 1024 * 1024
    ? `${Math.max(1, Math.round(version.sizeBytes / 1024))} KB`
    : `${(version.sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
  return (
    <div className="min-w-0">
      {showFilename && <p className="text-sm font-medium [overflow-wrap:anywhere]">{version.filename}</p>}
      <p className="mt-1 text-xs text-muted-foreground">
        {version.uploadedByName} · <time dateTime={version.uploadedAt}>{reviewTimestamp(version.uploadedAt)}</time> · {size}
      </p>
    </div>
  );
}

export function DocumentCenterCard({ transactionId, center, loading, error, actionsDisabled, currentRevision, pendingReviewId, checklistTarget, onChecklistTarget, onReturn, onRefresh }: {
  transactionId: string;
  center: DocumentCenter | undefined;
  loading: boolean;
  error: Error | null;
  actionsDisabled: boolean;
  currentRevision: boolean;
  pendingReviewId?: string;
  checklistTarget?: ChecklistDocumentTarget | null;
  onChecklistTarget?: (target: ChecklistDocumentTarget | null) => void;
  onReturn: (selection: DocumentReturnSelection) => void;
  onRefresh: () => void;
}) {
  const [upload, setUpload] = useState<UploadTarget | null>(null);
  const [preview, setPreview] = useState<PreviewSelection | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const allDocuments = center?.documents ?? [];
  const visibleDocuments = checklistTarget ? allDocuments.filter(document => document.checklistItemId === checklistTarget.itemId) : allDocuments;
  const checklistVersionId = checklistTarget?.attachmentId;
  const checklistDocument = checklistVersionId ? visibleDocuments.find(document => document.versions.some(version => version.id === checklistVersionId)) : undefined;
  const previewDocument = preview ? allDocuments.find(document => document.id === preview.documentId) : checklistDocument;
  const previewVersionId = preview?.versionId ?? checklistVersionId;
  const canAddStandalone = allDocuments.filter(document => !document.checklistItemId).length < MAX_CLOSING_DOCUMENTS;
  const canUpload = Boolean(center?.canUpload && !actionsDisabled && !error);
  const returnIds = new Set(center?.unresolvedReturns);

  function showPreview(documentId: string, versionId: string, compare = false) {
    setPreview({ documentId, versionId, compare });
  }

  function closePreview() {
    setPreview(null);
    if (checklistTarget?.attachmentId) onChecklistTarget?.({ ...checklistTarget, attachmentId: undefined });
  }

  return (
    <Card id="document-center" tabIndex={-1} className="scroll-mt-24 overflow-hidden" aria-labelledby="document-center-title">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border bg-tint/50 p-4 sm:p-5">
        <div className="flex min-w-0 items-start gap-3">
          <IconWell icon={Files} />
          <div className="min-w-0">
            <h3 id="document-center-title" className="font-semibold tracking-tight">Document Center</h3>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">Checklist attachments and supporting documents for the closing packet.</p>
          </div>
        </div>
        {pendingReviewId && (
          <Button asChild size="sm" variant="outline">
            <a href="#closing-review" onClick={() => document.getElementById("closing-review")?.focus({ preventScroll: true })}>Go to broker review<ArrowDown aria-hidden /></a>
          </Button>
        )}
        {center && canUpload && canAddStandalone && !checklistTarget && (
          <Button type="button" onClick={() => { setNotice(null); setUpload({ expectedUpdatedAt: center.updatedAt }); }}><Plus aria-hidden />Upload document</Button>
        )}
      </div>
      {checklistTarget && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5" role="region" aria-label="Checklist file filter">
          <p className="min-w-0 text-sm [overflow-wrap:anywhere]"><span className="text-muted-foreground">Checklist item</span> <span className="font-medium">{checklistTarget.itemLabel}</span></p>
          <Button type="button" size="sm" variant="outline" onClick={() => onChecklistTarget?.(null)}>Show all documents</Button>
        </div>
      )}
      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5" role="alert">
          <p className="text-sm text-muted-foreground">Transaction documents could not be loaded.</p>
          <Button type="button" size="sm" variant="outline" disabled={loading} onClick={onRefresh}>Retry</Button>
        </div>
      ) : !center ? (
        <div className="p-4 sm:p-5" aria-busy="true" aria-label="Loading closing documents"><Skeleton className="h-14 w-full" /></div>
      ) : visibleDocuments.length === 0 ? (
        <div className="p-4 sm:p-5">
          <p className="text-sm font-medium">{checklistTarget ? "No files linked to this checklist item" : "No transaction documents uploaded"}</p>
          {canUpload && !checklistTarget && <p className="mt-1 text-sm text-muted-foreground">Attach a file in the checklist or upload a closing document here.</p>}
        </div>
      ) : (
        <ul aria-label="Transaction documents" className="grid gap-3 p-4 sm:p-5">
          {visibleDocuments.map(document => {
            const version = document.versions[0];
            if (!version) return null;
            const returned = returnIds.has(version.id);
            const canReplace = canUpload && document.versions.length < MAX_CLOSING_DOCUMENT_VERSIONS;
            const canReturn = !actionsDisabled && Boolean(pendingReviewId && version.status === "submitted" && version.reviewId === pendingReviewId);
            return (
              <li key={document.id} className="min-w-0 overflow-hidden rounded-panel border border-border">
                <div className="space-y-3 p-3.5 sm:p-4">
                  <div className="flex min-w-0 items-start gap-3">
                    <IconWell icon={FileText} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-sm font-semibold [overflow-wrap:anywhere]">{document.checklistItemId ? version.filename : document.title}</h4>
                        <Badge variant={version.status === "accepted" ? "default" : "outline"}>{closingDocumentVersionLabel(version)}</Badge>
                      </div>
                      {document.checklistItemLabel && <p className="mt-1 text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]">Checklist · {document.checklistItemLabel}</p>}
                      <div className="mt-1"><VersionMetadata version={version} showFilename={!document.checklistItemId} /></div>
                    </div>
                  </div>
                  {returned && (
                    <div className="rounded-panel border border-amber-500/30 bg-amber-500/10 p-3">
                      <p className="text-xs font-semibold">Replacement requested for Version {version.versionNumber}</p>
                      {version.returnReason && <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{version.returnReason}</p>}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    {document.versions.length > 1 && <Button type="button" variant="outline" size="sm" onClick={() => showPreview(document.id, version.id, true)}><Columns2 aria-hidden />Compare versions</Button>}
                    <Button type="button" size="sm" variant="outline" onClick={() => showPreview(document.id, version.id)}><Eye aria-hidden />{!version.contentType || version.contentType === "application/pdf" ? "View PDF" : "View image"}</Button>
                    {canReturn && <Button type="button" variant="outline" size="sm" onClick={() => onReturn({ documentTitle: document.checklistItemId ? version.filename : document.title, versionId: version.id, versionNumber: version.versionNumber })}><RotateCcw aria-hidden />Send document back</Button>}
                    {canReplace && <Button type="button" variant={returned ? "default" : "ghost"} size="sm" onClick={() => {
                      setNotice(null);
                      setUpload({ document, expectedUpdatedAt: center.updatedAt });
                    }}><Upload aria-hidden />Upload replacement</Button>}
                    <ClosingDocumentDownload transactionId={transactionId} version={version} />
                  </div>
                </div>
                {document.versions.length > 1 && (
                  <details className="border-t border-border bg-tint/30 px-3.5 sm:px-4">
                    <summary className="cursor-pointer py-2.5 text-xs font-medium">Version history ({document.versions.length})</summary>
                    <ol className="divide-y divide-border">
                      {document.versions.slice(1).map(previous => (
                        <li key={previous.id} className="space-y-2 py-3">
                          <p className="text-xs font-medium">{closingDocumentVersionLabel(previous)}</p>
                          <VersionMetadata version={previous} />
                          {previous.returnReason && <p className="whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">{previous.returnReason}</p>}
                          <div className="flex flex-wrap items-center gap-2">
                            <Button type="button" variant="outline" size="sm" onClick={() => showPreview(document.id, previous.id)}>View version {previous.versionNumber}</Button>
                            <ClosingDocumentDownload transactionId={transactionId} version={previous} />
                          </div>
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {center && !currentRevision && !loading && !error && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 sm:px-5">
          <p role="status" className="text-sm text-muted-foreground">Refresh the transaction to review its current closing documents.</p>
          <Button size="sm" variant="outline" type="button" onClick={onRefresh}>Refresh</Button>
        </div>
      )}
      {notice && <p role="status" className="border-t border-border px-4 py-3 text-sm sm:px-5">{notice}</p>}
      {upload && center && <DocumentUploadDialog transactionId={transactionId} target={upload} currentDocument={allDocuments.find(document => document.id === upload.document?.id)} updatedAt={center.updatedAt} canUpload={canUpload && Boolean(upload.document || canAddStandalone)} onClose={() => setUpload(null)} onSaved={message => {
        setNotice(message);
        setUpload(null);
      }} onRefresh={onRefresh} />}
      {previewDocument && previewVersionId && <ClosingDocumentPreview key={`${previewDocument.id}-${previewVersionId}-${Boolean(preview?.compare)}`} transactionId={transactionId} document={previewDocument} versionId={previewVersionId} compare={Boolean(preview?.compare)} onClose={closePreview} />}
    </Card>
  );
}
