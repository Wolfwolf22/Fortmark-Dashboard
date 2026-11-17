"use client";

import { useId, useRef, useState } from "react";
import { ArrowRight, CalendarDays, Check, ClipboardCheck, FileText, Flag, RotateCcw, Send, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { IconWell } from "@/components/ui/icon-well";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { getClosingDocuments, mutateClosingReview } from "@/lib/data/adapters/transaction-workspace";
import { useQuery } from "@/lib/data/hooks";
import { calendarDayKey, formatTransactionDay } from "@/lib/transactions/calendar-days";
import { checklistBlockers, checklistMissingStages } from "@/lib/transactions/checklist-domain";
import { CLOSE_ACKNOWLEDGEMENT_VERSION } from "@/lib/transactions/close-acknowledgement";
import { isActualClosingDate, type ClosingReview, type ClosingReviewRound } from "@/lib/transactions/closing-review-domain";
import type { TransactionWorkspace } from "@/lib/transactions/workspace-domain";
import { cn } from "@/lib/utils";
import { ClosingAcknowledgementFields } from "./closing-acknowledgement-fields";
import { DocumentCenterCard, type ChecklistDocumentTarget, type DocumentReturnSelection } from "./document-center";
import { reviewTimestamp, transactionFailure, transactionWriteUncertain } from "./workspace-state";

type Action = "submit" | "return" | "approve";
type Proposal = { action: Action; updatedAt: string; reviewId?: string; actualClosingDate?: string | null; resubmit?: boolean; documentReturn?: DocumentReturnSelection };
const statusText = {
  not_submitted: "Ready to submit",
  pending: "Pending broker review",
  returned: "Changes requested",
  approved: "Accepted",
  needs_resubmission: "Resubmission needed",
} satisfies Record<ClosingReview["status"], string>;

const actionCopy = {
  submit: { title: "Submit closing packet", description: "Enter the actual closing date. The completed checklist and saved documents go to the broker as one packet.", label: "Send to broker" },
  return: { title: "Send back to agent", description: "The agent will see your reason and can resubmit after addressing it.", label: "Send back" },
  approve: { title: "Accept and close", description: "Confirm the actual closing date to approve the entire transaction and update Home.", label: "Accept and close" },
};

function ReviewRound({ round, superseded }: { round: ClosingReviewRound; superseded: boolean }) {
  return (
    <li className="min-w-0 space-y-1 py-3">
      <p className="text-sm font-medium">Submitted{round.submittedByName ? ` by ${round.submittedByName}` : ""}</p>
      <p className="text-xs text-muted-foreground">{reviewTimestamp(round.submittedAt)}</p>
      {round.actualClosingDate && <p className="text-sm">Actual closing <time dateTime={round.actualClosingDate}>{formatTransactionDay(round.actualClosingDate)}</time></p>}
      {round.submissionNote && <p className="whitespace-pre-wrap break-words text-sm">{round.submissionNote}</p>}
      {superseded && <p className="text-xs text-muted-foreground">Superseded by a newer file revision.</p>}
      {round.decidedAt && (
        <div className="mt-2 border-l border-border pl-3">
          <p className="text-sm font-medium">{round.status === "approved" ? "Accepted" : "Sent back"}{round.decidedByName ? ` by ${round.decidedByName}` : ""}</p>
          <p className="text-xs text-muted-foreground">{reviewTimestamp(round.decidedAt)}</p>
          {round.reason && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{round.reason}</p>}
        </div>
      )}
    </li>
  );
}

export function ClosingReviewCard({ workspace, actionsDisabled, checklistTarget, onChecklistTarget, onSaved, onRefresh }: {
  workspace: TransactionWorkspace;
  actionsDisabled: boolean;
  checklistTarget?: ChecklistDocumentTarget | null;
  onChecklistTarget?: (target: ChecklistDocumentTarget | null) => void;
  onSaved: (workspace: TransactionWorkspace) => void;
  onRefresh: () => void;
}) {
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [note, setNote] = useState("");
  const [returnedVersionIds, setReturnedVersionIds] = useState<string[]>([]);
  const [actualClosingDate, setActualClosingDate] = useState("");
  const [dateConfirmed, setDateConfirmed] = useState(false);
  const dateInputId = useId();
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<Parameters<typeof mutateClosingReview>[1] | null>(null);
  const saving = useRef(false);
  const review = workspace.closingReview;
  const { transaction, checklist } = workspace;
  const documents = useQuery(() => getClosingDocuments(transaction.id), [transaction.id, workspace.updatedAt]);
  const center = documents.data;
  const currentDocuments = Boolean(center && !documents.error && Date.parse(center.updatedAt) === Date.parse(workspace.updatedAt));
  const reviewingDisabled = actionsDisabled || !currentDocuments;
  const replacementsNeeded = Boolean(center?.unresolvedReturns.length);
  const latest = review?.rounds[0];
  const submittedDocuments = center?.documents.flatMap(document => {
    const submitted = document.versions.find(version => version.status === "submitted" && version.reviewId === latest?.id);
    return submitted ? [{ documentTitle: document.checklistItemId ? submitted.filename : document.title, versionId: submitted.id, versionNumber: submitted.versionNumber }] : [];
  }) ?? [];
  function refresh() {
    documents.refetch();
    onRefresh();
  }
  const documentCard = (
    <DocumentCenterCard
      transactionId={transaction.id}
      center={center}
      loading={documents.loading}
      error={documents.error}
      actionsDisabled={reviewingDisabled}
      currentRevision={currentDocuments}
      pendingReviewId={review?.canDecide ? latest?.id : undefined}
      checklistTarget={checklistTarget}
      onChecklistTarget={onChecklistTarget}
      onReturn={selection => open("return", selection)}
      onRefresh={refresh}
    />
  );
  const closingStage = transaction.stage === "closing_prep";
  if (!review?.required || (!closingStage && transaction.stage !== "closed" && review.status === "not_submitted")) return documentCard;

  const closed = transaction.stage === "closed";
  const blockers = checklistBlockers(checklist.items, transaction.stage, "closed");
  const missingStages = checklistMissingStages(checklist.items, transaction.stage, "closed");
  const checklistReady = !blockers.length && !missingStages.length;
  const inReview = review.status === "pending";
  const approved = review.status === "approved";
  const returned = review.status === "returned";
  const mustResubmit = returned || review.status === "needs_resubmission";
  const canSubmit = !reviewingDisabled && review.canSubmit && checklistReady && !replacementsNeeded;
  const canDecide = !reviewingDisabled && review.canDecide;
  const stale = Boolean(proposal && proposal.updatedAt !== workspace.updatedAt);
  const copy = proposal ? actionCopy[proposal.action] : null;
  const dialogTitle = proposal?.documentReturn ? "Send document back" : proposal?.action === "approve" && copy
    ? `${copy.title} ${transaction.side === "buyer" ? "Buyer" : "Listing"} file`
    : proposal?.resubmit ? "Resubmit closing packet" : copy?.title;
  const now = new Date();
  const today = calendarDayKey(now);
  const validClosingDate = isActualClosingDate(actualClosingDate, now);
  const canSave = proposal?.action === "submit"
    ? canSubmit && acknowledged && validClosingDate
    : Boolean(canDecide && proposal?.reviewId && (proposal.action === "return"
      ? note.trim() && (!proposal.documentReturn || returnedVersionIds.length > 0)
      : proposal.actualClosingDate && dateConfirmed));

  function open(action: Action, documentReturn?: DocumentReturnSelection) {
    setProposal({
      action,
      updatedAt: workspace.updatedAt,
      reviewId: latest?.id,
      actualClosingDate: latest?.actualClosingDate,
      resubmit: action === "submit" && mustResubmit,
      documentReturn,
    });
    setNote("");
    setReturnedVersionIds(documentReturn ? [documentReturn.versionId] : []);
    setActualClosingDate(latest?.actualClosingDate ?? "");
    setDateConfirmed(false);
    setAcknowledged(false);
    setError(null);
    setUncertain(false);
    attempt.current = null;
  }

  async function save(retry = false) {
    if (!proposal || saving.current) return;
    if (!retry) {
      const content = note.trim();
      if (stale || uncertain || !canSave) return;
      const base = { requestId: crypto.randomUUID(), expectedUpdatedAt: proposal.updatedAt };
      if (proposal.action === "submit") {
        attempt.current = {
          ...base,
          action: "submit",
          actualClosingDate,
          note: content || undefined,
          closeAcknowledgement: { version: CLOSE_ACKNOWLEDGEMENT_VERSION, reviewedToEnd: true, acknowledged: true },
        };
      } else if (proposal.action === "return" && proposal.reviewId) {
        attempt.current = { ...base, action: "return", reviewId: proposal.reviewId, reason: content, ...(returnedVersionIds.length ? { documentVersionIds: returnedVersionIds } : {}) };
      } else if (proposal.reviewId && proposal.actualClosingDate) {
        attempt.current = { ...base, action: "approve", reviewId: proposal.reviewId, actualClosingDate: proposal.actualClosingDate, reason: content || undefined };
      }
    }
    if (!attempt.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await mutateClosingReview(transaction.id, attempt.current);
      onSaved(result);
      refresh();
      setProposal(null);
      setUncertain(false);
      attempt.current = null;
    } catch (failure) {
      const code = (failure as { code?: string } | null)?.code;
      setError(code === "closing_documents_need_replacement"
        ? "Replace the returned files in Document Center before resubmitting."
        : transactionFailure(failure));
      setUncertain(transactionWriteUncertain(failure));
      refresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  let description = "Move the file to Closing prep to submit it for broker review.";
  if (!checklistReady) description = missingStages.length
    ? "Refresh the file to load the complete checklist before submitting."
    : `Complete ${blockers.length === 1 ? "the last required checklist item" : `the ${blockers.length} remaining required checklist items`} before submitting.`;
  if (closed) description = approved && latest?.decidedByName
    ? `Accepted and closed by ${latest.decidedByName}. Review decisions remain in the file history.`
    : "The transaction is closed. Review decisions remain in the file history.";
  else if (inReview) description = canDecide
    ? "Make one decision for the transaction. Open supporting documents as needed."
    : "Your broker will close the file when they accept it. If you make changes while it’s pending, resubmit the file.";
  else if (replacementsNeeded) description = "Upload replacements for the returned files in Document Center before resubmitting.";
  else if (returned) description = "Address the broker’s feedback, then resubmit this file.";
  else if (mustResubmit) description = "The file changed after submission. Send the current version back for broker review.";
  else if (canSubmit) description = "Submit the completed checklist and documents together for a single broker review at closing.";

  const step = closed ? 3 : checklistReady ? 1 : 0;
  const steps = [{ label: "Checklist", icon: FileText, done: checklistReady || closed }, { label: "Broker review", icon: ShieldCheck, done: closed }, { label: "Close file", icon: Flag, done: closed }];

  return (
    <>
    {documentCard}
    <Card id="closing-review" tabIndex={-1} className="scroll-mt-24 overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border bg-tint/50 p-4 sm:p-5">
        <div className="flex min-w-0 items-start gap-3">
          <IconWell icon={ClipboardCheck} />
          <div className="min-w-0">
            <h3 className="font-semibold tracking-tight">Broker closing review</h3>
            <p className="mt-1 max-w-xl text-sm leading-relaxed text-muted-foreground" aria-live="polite">{description}</p>
          </div>
        </div>
        <Badge variant={approved || closed ? "default" : "outline"} className="shrink-0">
          {closed ? "Closed" : review.status === "not_submitted" && !canSubmit ? "File in progress" : statusText[review.status]}
        </Badge>
      </div>
      <div className="space-y-4 p-4 sm:p-5">
        <ol aria-label="Closing review progress" className="grid gap-2 sm:grid-cols-3">
          {steps.map(({ label, icon: Icon, done }, index) => (
            <li key={label} aria-current={index === step ? "step" : undefined} className={cn(
              "flex min-w-0 items-center gap-2 rounded-panel border px-3 py-2.5 text-sm font-medium",
              done ? "border-border bg-tint" : index === step ? "border-foreground/30 bg-card" : "border-border text-muted-foreground",
            )}>
              {done ? <Check size={15} aria-hidden /> : <Icon size={15} aria-hidden />}
              {label}
              {done && <span className="sr-only">complete</span>}
            </li>
          ))}
        </ol>
        {returned && latest?.reason && (
          <section aria-label="Broker feedback" className="rounded-panel border border-amber-500/30 bg-amber-500/10 p-3.5">
            <p className="text-xs font-semibold">Broker feedback</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{latest.reason}</p>
          </section>
        )}
        {inReview && latest?.actualClosingDate && (
          <section aria-label="Submitted closing date" className="flex items-center gap-3 rounded-panel border border-border bg-tint p-3.5">
            <IconWell icon={CalendarDays} />
            <div>
              <p className="text-xs text-muted-foreground">Actual closing date</p>
              <time dateTime={latest.actualClosingDate} className="text-sm font-semibold">{formatTransactionDay(latest.actualClosingDate)}</time>
            </div>
          </section>
        )}
        {inReview && latest?.submissionNote && (
          <section aria-label="Agent submission note" className="rounded-panel border border-border bg-tint p-3.5">
            <p className="text-xs font-semibold">Agent’s submission note</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{latest.submissionNote}</p>
          </section>
        )}
        {canDecide && latest?.acknowledgedAt && (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Check size={14} aria-hidden />
            Agent acknowledgment recorded {reviewTimestamp(latest.acknowledgedAt)}
          </p>
        )}
        {!closed && (
          <div className="flex flex-wrap items-center gap-2">
            {canSubmit && <Button type="button" onClick={() => open("submit")}><Send aria-hidden />{mustResubmit ? "Resubmit closing packet" : "Submit closing packet"}</Button>}
            {canDecide && <>
              <Button type="button" onClick={() => open("approve")}><ShieldCheck aria-hidden />Accept and close</Button>
              <Button type="button" variant="outline" onClick={() => open("return")}><RotateCcw aria-hidden />Send back</Button>
            </>}
            <Button variant={!checklistReady && !mustResubmit ? "outline" : "ghost"} asChild><a href="#transaction-checklist" onClick={() => document.getElementById("transaction-checklist")?.focus({ preventScroll: true })}>Open stage checklist<ArrowRight aria-hidden /></a></Button>
          </div>
        )}
        {review.rounds.length > 0 && (
          <details className="rounded-panel border border-border px-3">
            <summary className="cursor-pointer py-3 text-sm font-medium">Broker review history ({review.rounds.length})</summary>
            <ol className="divide-y divide-border border-t border-border">
              {review.rounds.map(round => <ReviewRound key={round.id} round={round} superseded={round.status === "pending" && (round.id !== latest?.id || !inReview)} />)}
            </ol>
          </details>
        )}
      </div>
      {proposal && copy && (
        <Dialog open onOpenChange={value => { if (!value && !busy && !uncertain) setProposal(null); }}>
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto"
            hideClose={busy || uncertain}
            focusFallback={() => document.getElementById("closing-review")}
            onEscapeKeyDown={event => { if (busy || uncertain) event.preventDefault(); }}
            onInteractOutside={event => event.preventDefault()}
          >
            <DialogHeader>
              <DialogTitle>{dialogTitle}</DialogTitle>
              <DialogDescription>
                {proposal.documentReturn ? `${proposal.documentReturn.documentTitle} · Version ${proposal.documentReturn.versionNumber}. The agent must replace this file before resubmitting.` : copy.description}
              </DialogDescription>
            </DialogHeader>
            <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save(); }}>
              {proposal.action === "submit" && !uncertain && (
                <>
                  <div className="grid gap-1.5">
                    <Label htmlFor={dateInputId}>Actual closing date</Label>
                    <Input id={dateInputId} type="date" max={today} required value={actualClosingDate}
                      onChange={event => setActualClosingDate(event.target.value)} disabled={busy || stale}
                      aria-describedby={`${dateInputId}-help`} aria-invalid={Boolean(actualClosingDate && !validClosingDate)} />
                    <p id={`${dateInputId}-help`} className="text-xs text-muted-foreground">
                      {actualClosingDate && !validClosingDate ? "Enter a valid date on or before today." : "Enter the day the transaction actually closed."}
                      {workspace.details.closingDate && ` Scheduled closing · ${formatTransactionDay(workspace.details.closingDate)}.`}
                    </p>
                  </div>
                  <ClosingAcknowledgementFields checked={acknowledged} onChange={setAcknowledged} disabled={busy || stale} />
                </>
              )}
              {proposal.action === "approve" && proposal.actualClosingDate && (
                <div className="space-y-3 rounded-panel border border-border bg-tint p-4">
                  <div>
                    <p className="text-xs text-muted-foreground">Actual closing date submitted by the agent</p>
                    <time dateTime={proposal.actualClosingDate} className="text-base font-semibold">{formatTransactionDay(proposal.actualClosingDate)}</time>
                  </div>
                  <label className="flex items-start gap-3 text-sm">
                    <Checkbox checked={dateConfirmed} disabled={busy || stale || uncertain} onCheckedChange={value => setDateConfirmed(value === true)} />
                    <span>I confirm this is the actual closing date.</span>
                  </label>
                  <p className="text-xs text-muted-foreground">This date is used for closed reporting. If it needs a correction, send the file back to the agent.</p>
                </div>
              )}
              {proposal.action === "return" && submittedDocuments.length > 0 && (
                <fieldset className="space-y-2 rounded-panel border border-border p-3">
                  <legend className="px-1 text-sm font-semibold">Files to replace</legend>
                  {submittedDocuments.map(document => (
                    <label key={document.versionId} className="flex items-start gap-3 text-sm">
                      <Checkbox
                        checked={returnedVersionIds.includes(document.versionId)}
                        disabled={busy || stale || uncertain || proposal.documentReturn?.versionId === document.versionId}
                        onCheckedChange={checked => setReturnedVersionIds(previous => checked === true
                          ? [...previous, document.versionId]
                          : previous.filter(id => id !== document.versionId))}
                      />
                      <span className="[overflow-wrap:anywhere]">{document.documentTitle} · Version {document.versionNumber}</span>
                    </label>
                  ))}
                  {!proposal.documentReturn && <p className="text-xs text-muted-foreground">Select any files the agent needs to replace.</p>}
                </fieldset>
              )}
              <label className="grid gap-1.5 text-sm font-medium">
                {proposal.action === "return" ? "Reason for sending back" : "Note (optional)"}
                <Textarea value={note} onChange={event => setNote(event.target.value)} maxLength={2000} required={proposal.action === "return"} disabled={busy || uncertain} rows={4} />
              </label>
              {stale && !uncertain && <p role="alert" className="text-sm text-muted-foreground">The file changed. Open a new review action to use the current version.</p>}
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setProposal(null)}>{uncertain ? "Dismiss" : "Cancel"}</Button>
                {uncertain
                  ? <Button type="button" disabled={busy} onClick={() => void save(true)}>{busy ? "Checking…" : "Check save result"}</Button>
                  : <Button type="submit" disabled={busy || stale || !canSave}>{busy ? "Saving…" : proposal.resubmit ? "Resubmit to broker" : copy.label}</Button>}
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </Card>
    </>
  );
}
