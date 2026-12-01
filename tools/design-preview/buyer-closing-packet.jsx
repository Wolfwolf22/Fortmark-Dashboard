import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, CalendarDays, Check, Download, FileText, RotateCcw, Send, ShieldCheck, Upload } from "lucide-react";
import { PageIntro } from "@/components/common/page-intro";
import { useSessionUser } from "@/components/layout/session-user";
import { ClosingAcknowledgementFields } from "@/components/transactions/closing-acknowledgement-fields";
import { reviewTimestamp, transactionFailure } from "@/components/transactions/workspace-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiPath } from "@/lib/routes";
import { calendarDayKey, formatTransactionDay } from "@/lib/transactions/calendar-days";
import { CLOSE_ACKNOWLEDGEMENT_VERSION } from "@/lib/transactions/close-acknowledgement";
import { isActualClosingDate } from "@/lib/transactions/closing-review-domain";

const STATUS = {
  pending: "Pending broker review",
  returned: "Changes requested",
  approved: "Closed",
  not_submitted: "Ready to submit",
  needs_resubmission: "Resubmission needed",
};

const MAX_PDF_BYTES = 4 * 1024 * 1024;

async function packetRequest(endpoint, input) {
  const multipart = input instanceof FormData;
  const response = await fetch(endpoint, input ? {
    method: "POST",
    headers: multipart ? undefined : { "Content-Type": "application/json" },
    body: multipart ? input : JSON.stringify(input),
  } : undefined);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error("Document packet request failed"), { status: response.status, code: body?.error });
  }
  return response.json();
}

function packetFailure(error) {
  switch (error?.code) {
    case "packet_replacement_required": return "Replace the returned PDF before resubmitting the packet.";
    case "invalid_attachment":
    case "file_too_large": return "Select a valid PDF no larger than 4 MB.";
    case "packet_replacement_unchanged": return "This PDF matches the returned version. Choose the revised document.";
    case "packet_version_limit": return "This closing statement has reached the preview’s version limit.";
    case "packet_version_changed": return "The submitted document changed. Review the latest packet before continuing.";
    default: return transactionFailure(error ?? {});
  }
}

function FileVersion({ endpoint, version, designation }) {
  const [download, setDownload] = useState(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let url;
    async function load() {
      try {
        const response = await fetch(`${endpoint}/versions/${encodeURIComponent(version.id)}`);
        if (!response.ok) throw new Error("PDF unavailable");
        const pdf = await response.blob();
        if (cancelled) return;
        url = URL.createObjectURL(pdf);
        setDownload(url);
      } catch {
        if (!cancelled) setUnavailable(true);
      }
    }
    void load();
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [endpoint, version.id]);

  const title = `Version ${version.number} · ${designation}`;
  const preview = version.previewUrl?.startsWith("data:image/svg+xml") ? version.previewUrl : null;
  return <article className="min-w-0 overflow-hidden rounded-panel border border-border bg-card" aria-label={title}>
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border p-4">
      <div className="min-w-0 flex-1">
        <h4 className="text-sm font-semibold">{title}</h4>
        <p className="mt-1 break-all text-xs text-muted-foreground">{version.filename}</p>
        <p className="mt-1 text-xs text-muted-foreground">{version.uploadedBy} · {reviewTimestamp(version.uploadedAt)}</p>
      </div>
      {download && <Button asChild variant="outline" size="sm"><a href={download} download={version.filename} aria-label={`Download version ${version.number} PDF`}><Download aria-hidden />PDF</a></Button>}
    </div>
    <div className="max-h-[34rem] overflow-auto bg-tint/60 p-2 sm:p-4">
      {preview ? <img src={preview} alt={version.previewDescription ?? `${version.filename}, ${designation.toLowerCase()}`} className="mx-auto block h-auto w-full max-w-2xl rounded-sm border border-border/70 bg-white shadow-sm" />
        : download ? <><iframe src={download} title={`${version.filename} PDF preview`} sandbox="" className="h-[29rem] w-full rounded-sm border border-border bg-white" />
          <p className="mt-2 text-xs text-muted-foreground">Use the PDF download if your browser cannot display this file.</p></>
        : <p role="status" className="p-5 text-sm text-muted-foreground">{unavailable ? "This PDF could not be opened." : "Loading PDF…"}</p>}
      {unavailable && preview && <p role="status" className="mt-2 text-xs text-muted-foreground">The PDF download is unavailable.</p>}
    </div>
  </article>;
}

const DIALOG = {
  return: { title: "Send document back", description: "The agent will receive feedback on this submitted version and replace the PDF before resubmitting.", label: "Send back" },
  replace: { title: "Upload replacement PDF", description: "The new file will be saved as the next version. The returned PDF remains in the packet history.", label: "Save replacement" },
  submit: { title: "Resubmit closing packet", description: "Send the replacement PDF and actual closing date to the broker.", label: "Resubmit to broker" },
  approve: { title: "Approve and close", description: "Confirm the agent’s actual closing date and accept the submitted PDF.", label: "Accept and close" },
};

function PacketAction({ action, packet, onAction, onClose, busy, failure, needsReload, onReload }) {
  const fieldId = useId();
  const [reason, setReason] = useState("");
  const [file, setFile] = useState(null);
  const [fileError, setFileError] = useState("");
  const [actualClosingDate, setActualClosingDate] = useState(packet.actualClosingDate ?? "");
  const [confirmed, setConfirmed] = useState(false);
  const copy = DIALOG[action];
  const reviewedVersion = packet.document.versions.find(version => version.id === packet.document.submittedVersionId);
  const missing = {
    return: !reason.trim(),
    replace: !file,
    submit: !confirmed || !isActualClosingDate(actualClosingDate),
    approve: !confirmed || !packet.actualClosingDate,
  }[action];

  function chooseFile(next) {
    setFile(null);
    setFileError("");
    if (!next) return;
    if (next.size > MAX_PDF_BYTES || !next.size || !/\.pdf$/i.test(next.name) || (next.type && next.type !== "application/pdf")) {
      setFileError("Select a PDF no larger than 4 MB.");
      return;
    }
    setFile(next);
  }

  function submit(event) {
    event.preventDefault();
    if (missing || busy || needsReload) return;
    switch (action) {
      case "return": return onAction({ action, reason: reason.trim(), reviewId: packet.reviewId, versionId: packet.document.submittedVersionId });
      case "replace": return onAction({ action, versionId: packet.document.feedback.versionId }, file);
      case "submit": return onAction({ action, actualClosingDate, closeAcknowledgement: { version: CLOSE_ACKNOWLEDGEMENT_VERSION, reviewedToEnd: true, acknowledged: true } });
      case "approve": return onAction({ action, reviewId: packet.reviewId, actualClosingDate: packet.actualClosingDate, versionId: packet.document.submittedVersionId });
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto" hideClose={busy}>
      <DialogHeader>
        <DialogTitle>{copy.title}</DialogTitle>
        <DialogDescription>{copy.description}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        {(action === "return" || action === "approve") && reviewedVersion && <p className="flex flex-wrap items-center gap-2 rounded-panel border border-border bg-tint p-3 text-sm">
          <FileText size={16} aria-hidden /><span className="font-medium">{packet.document.label}</span><span className="text-muted-foreground">Version {reviewedVersion.number}</span>
        </p>}
        {action === "return" && <div className="space-y-2">
          <Label htmlFor={fieldId}>Reason for sending back</Label>
          <Textarea id={fieldId} value={reason} onChange={event => setReason(event.target.value)} required maxLength={2000} placeholder="Explain what the agent needs to correct." disabled={busy} />
        </div>}
        {action === "replace" && <div className="space-y-2">
          <Label htmlFor={fieldId}>Replacement PDF</Label>
          <Input id={fieldId} type="file" accept="application/pdf,.pdf" onChange={event => chooseFile(event.currentTarget.files?.[0])} disabled={busy} />
          {fileError && <p role="alert" className="text-sm text-destructive">{fileError}</p>}
        </div>}
        {action === "submit" && <>
          <div className="space-y-2">
            <Label htmlFor={fieldId}>Actual closing date</Label>
            <Input id={fieldId} type="date" value={actualClosingDate} max={calendarDayKey()} required onChange={event => setActualClosingDate(event.target.value)} disabled={busy} />
          </div>
          <ClosingAcknowledgementFields checked={confirmed} onChange={setConfirmed} disabled={busy} />
        </>}
        {action === "approve" && <div className="space-y-3 rounded-panel border border-border p-4">
          <p className="text-sm"><strong>Actual closing date</strong> · <time dateTime={packet.actualClosingDate}>{formatTransactionDay(packet.actualClosingDate)}</time></p>
          <label className="flex items-start gap-3 text-sm">
            <Checkbox checked={confirmed} onCheckedChange={value => setConfirmed(value === true)} disabled={busy} />
            <span>I confirm this is the actual closing date.</span>
          </label>
        </div>}
        {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          {needsReload ? <Button type="button" onClick={onReload}>Review latest packet</Button>
            : <Button type="submit" variant={action === "return" ? "outline" : "default"} disabled={busy || missing}>{busy ? "Saving…" : copy.label}</Button>}
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

export default function BuyerClosingPacket({ transactionId }) {
  const role = useSessionUser().role;
  const reviewer = role === "Broker" || role === "Admin";
  const endpoint = apiPath(`/api/transactions/${encodeURIComponent(transactionId)}/closing-packet`);
  const [packet, setPacket] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [generation, setGeneration] = useState(0);
  const [action, setAction] = useState(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [needsReload, setNeedsReload] = useState(false);
  const [notice, setNotice] = useState("");
  const saving = useRef(false);
  const attempt = useRef(null);

  useEffect(() => {
    let cancelled = false;
    packetRequest(endpoint).then(result => {
      if (!cancelled) setPacket(result);
    }).catch(error => {
      if (!cancelled) setLoadError(packetFailure(error));
    });
    return () => { cancelled = true; };
  }, [endpoint, generation, role]);

  function open(nextAction) {
    setFailure("");
    setNotice("");
    setAction(nextAction);
  }

  function reload() {
    setLoadError("");
    setPacket(null);
    setAction(null);
    setFailure("");
    setNeedsReload(false);
    attempt.current = null;
    setGeneration(value => value + 1);
  }

  async function save(fields, file) {
    if (saving.current || !packet || needsReload) return;
    saving.current = true;
    setBusy(true);
    setFailure("");
    const key = JSON.stringify([fields, packet.updatedAt]);
    const previous = attempt.current;
    const requestId = previous?.key === key && previous?.file === file ? previous.requestId : crypto.randomUUID();
    attempt.current = { key, file, requestId };
    const payload = { ...fields, requestId, expectedUpdatedAt: packet.updatedAt };
    const body = file ? new FormData() : payload;
    if (file) {
      for (const [name, value] of Object.entries(payload)) body.set(name, value);
      body.set("file", file);
    }
    try {
      setPacket(await packetRequest(endpoint, body));
      setNotice({
        return: "Document sent back with your feedback.",
        replace: "Replacement saved. Resubmit the packet to start broker review.",
        replaceSample: "Sample replacement saved. Resubmit the packet to start broker review.",
        submit: "Closing packet resubmitted for broker review.",
        approve: "Closing packet accepted and transaction closed.",
      }[fields.action]);
      attempt.current = null;
      setAction(null);
    } catch (error) {
      setFailure(packetFailure(error));
      if (["conflict", "packet_version_changed", "closing_review_not_available", "actual_closing_date_changed"].includes(error?.code)) setNeedsReload(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const current = packet?.document.versions.find(version => version.id === packet.document.currentVersionId);
  const previous = packet?.document.versions.find(version => version.id !== current?.id && version.id === packet.document.feedback?.versionId)
    ?? packet?.document.versions.find(version => version.id !== current?.id);
  const currentLabel = packet?.status === "approved" ? "Accepted" : packet?.status === "returned" && current?.id === packet.document.feedback?.versionId
    ? "Returned" : current?.id === packet?.document.submittedVersionId ? "Submitted" : "Replacement draft";
  return <div className="min-w-0 space-y-5">
    <PageIntro title="Document Center" description="Buyer closing packet" icon={FileText} action={<Button asChild variant="outline" size="sm">
      <Link href={reviewer ? "/transactions?worklist=broker-review" : "/transactions"}><ArrowLeft aria-hidden />{reviewer ? "Broker queue" : "Transactions"}</Link>
    </Button>} />
    {loadError ? <Card className="space-y-3 p-5"><p role="alert" className="text-sm">{loadError}</p><Button type="button" variant="outline" onClick={reload}>Retry</Button></Card>
      : !packet ? <Skeleton className="h-64 w-full rounded-card" aria-label="Loading closing packet" /> : <>
        <Card className="flex flex-wrap items-start justify-between gap-4 p-4 sm:p-5">
          <div className="min-w-0 flex-1 basis-full sm:basis-auto">
            <h3 className="break-words text-xl font-semibold tracking-tight">{packet.address}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{packet.clientName} · MLS {packet.mlsNumber}</p>
            <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-3 text-sm">
              <div><dt className="text-xs text-muted-foreground">Actual closing date</dt><dd className="mt-1 flex items-center gap-2 font-semibold">
                <CalendarDays size={15} aria-hidden /><time dateTime={packet.closedDate ?? packet.actualClosingDate}>{formatTransactionDay(packet.closedDate ?? packet.actualClosingDate)}</time>
              </dd></div>
              {packet.scheduledClosingDate && <div><dt className="text-xs text-muted-foreground">Scheduled closing</dt><dd className="mt-1"><time dateTime={packet.scheduledClosingDate}>{formatTransactionDay(packet.scheduledClosingDate)}</time></dd></div>}
            </dl>
          </div>
          <Badge variant={packet.status === "approved" ? "default" : "outline"} className="shrink-0" role="status">{STATUS[packet.status] ?? "Closing packet"}</Badge>
        </Card>

        {packet.document.feedback && <section aria-labelledby="closing-packet-feedback" className={packet.status === "returned"
          ? "space-y-1 rounded-panel border border-amber-500/40 bg-amber-500/10 p-4"
          : "space-y-1 rounded-panel border border-border bg-tint/40 p-4"}>
          <h3 id="closing-packet-feedback" className="text-sm font-semibold">{packet.status === "returned" ? "Document feedback" : "Prior document feedback"}</h3>
          <p className="whitespace-pre-wrap break-words text-sm">{packet.document.feedback.reason}</p>
          <p className="text-xs text-muted-foreground">{packet.document.feedback.requestedBy} · {reviewTimestamp(packet.document.feedback.requestedAt)}</p>
        </section>}

        <section aria-labelledby="packet-document" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 id="packet-document" className="text-base font-semibold">{packet.document.label}</h3>
            <Badge variant="muted">{packet.document.versions.length} {packet.document.versions.length === 1 ? "version" : "versions"}</Badge>
          </div>
          {notice && <p role="status" className="rounded-panel border border-border bg-card p-3 text-sm">{notice}</p>}
          {failure && !action && <div className="space-y-2 rounded-panel border border-border bg-card p-3"><p role="alert" className="text-sm text-destructive">{failure}</p>{needsReload && <Button type="button" variant="outline" size="sm" onClick={reload}>Review latest packet</Button>}</div>}
          <div className="flex flex-wrap items-center gap-2">
            {packet.canReturn && <Button type="button" variant={packet.canApprove && previous ? "outline" : "default"} onClick={() => open("return")} disabled={busy || needsReload}><RotateCcw aria-hidden />Send document back</Button>}
            {packet.canReplace && <>
              <Button type="button" onClick={() => void save({ action: "replaceSample", versionId: packet.document.feedback.versionId })} disabled={busy || needsReload}><Check aria-hidden />{busy ? "Saving…" : "Use sample replacement"}</Button>
              <Button type="button" variant="outline" onClick={() => open("replace")} disabled={busy || needsReload}><Upload aria-hidden />Upload replacement</Button>
            </>}
            {packet.canResubmit && <Button type="button" onClick={() => open("submit")} disabled={busy || needsReload}><Send aria-hidden />Resubmit for review</Button>}
            {packet.canApprove && <Button type="button" variant={previous ? "default" : "outline"} onClick={() => open("approve")} disabled={busy || needsReload}><ShieldCheck aria-hidden />Approve closing</Button>}
          </div>
          {previous && <h4 className="pt-2 text-sm font-semibold">Compare document versions</h4>}
          <div className={previous ? "grid min-w-0 items-start gap-4 lg:grid-cols-2" : "max-w-3xl"}>
            {previous && <FileVersion key={previous.id} endpoint={endpoint} version={previous} designation={previous.id === packet.document.feedback?.versionId ? "Returned" : "Prior version"} />}
            {current && <FileVersion key={current.id} endpoint={endpoint} version={current} designation={currentLabel} />}
          </div>
        </section>

        {packet.document.versions.length > 1 && <details className="rounded-panel border border-border bg-card px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold">Version history</summary>
          <ol className="mt-3 divide-y divide-border text-sm">
            {packet.document.versions.map(version => <li key={version.id} className="min-w-0 py-2"><span className="font-medium">Version {version.number}</span> · <span className="break-all">{version.filename}</span> <span className="text-xs text-muted-foreground">· {reviewTimestamp(version.uploadedAt)}</span></li>)}
          </ol>
        </details>}
        {action && <PacketAction key={action} action={action} packet={packet} onAction={save} onClose={() => { setAction(null); if (!needsReload) setFailure(""); }} busy={busy} failure={failure} needsReload={needsReload} onReload={reload} />}
      </>}
  </div>;
}
