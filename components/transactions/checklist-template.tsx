"use client";

import { useRef, useState } from "react";
import { ClipboardCheck, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { getBuyerChecklistTemplate, getListingChecklistTemplate, publishBuyerChecklistTemplate, publishListingChecklistTemplate } from "@/lib/data/adapters/transaction-setup";
import { useQuery } from "@/lib/data/hooks";
import { TRANSACTION_STAGE_LABELS } from "@/lib/data/types";
import { ACTIVE_STAGES, type ActiveStage } from "@/lib/transactions/stages";
import {
  MAX_CHECKLIST_TEMPLATE_HELP,
  MAX_CHECKLIST_TEMPLATE_ITEMS,
  MAX_CHECKLIST_TEMPLATE_LABEL,
  publishChecklistTemplateSchema,
  type ChecklistTemplate,
  type ChecklistTemplateSide,
  type ChecklistTemplateItem,
  type PublishChecklistTemplateInput,
} from "@/lib/transactions/checklist-template";
import { transactionWriteUncertain } from "./workspace-state";

const checklistTemplates = {
  listing: { name: "Listing", get: getListingChecklistTemplate, publish: publishListingChecklistTemplate },
  buyer: { name: "Buyer", get: getBuyerChecklistTemplate, publish: publishBuyerChecklistTemplate },
};

function publicationError(error: unknown) {
  const { status } = (error ?? {}) as { status?: number };
  if (status === 403) return "Checklist templates are available to admins only.";
  if (status === 409) return "The published checklist changed. Load the latest version to review it before publishing.";
  if (status === 400) return "The draft has invalid checklist items. Review the labels, guidance and stages.";
  return "FortMark couldn’t confirm the checklist publication. Check the result to retry the same publication.";
}

export function ChecklistTemplatePanel({ side, onPendingChange }: { side: ChecklistTemplateSide; onPendingChange: (pending: boolean) => void }) {
  const template = checklistTemplates[side];
  const { data, error, loading, refetch } = useQuery(template.get, [side]);
  const forbidden = (error as { status?: number } | null)?.status === 403;
  return <div className="space-y-4">
    {error && <div className="space-y-3">
      <p role="alert" className="text-sm">{forbidden
        ? "Checklist templates are available to admins only."
        : `The latest ${template.name} checklist couldn’t be loaded.`}</p>
      <Button type="button" variant="outline" size="sm" disabled={loading} onClick={refetch}>Retry checklist</Button>
    </div>}
    {data && !forbidden && <ChecklistTemplateEditor side={side} latest={data} onRefresh={refetch} onPendingChange={onPendingChange} />}
    {!data && !error && <p role="status" className="text-sm">Loading {template.name} checklist…</p>}
  </div>;
}

function ChecklistTemplateEditor({ side, latest, onRefresh, onPendingChange }: {
  side: ChecklistTemplateSide;
  latest: ChecklistTemplate;
  onRefresh: () => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const template = checklistTemplates[side];
  const [baseline, setBaseline] = useState(latest);
  const [items, setItems] = useState(latest.items);
  const [requiresBrokerReview, setRequiresBrokerReview] = useState(latest.requiresBrokerReview);
  const [editing, setEditing] = useState<string | null>(null);
  const [review, setReview] = useState<PublishChecklistTemplateInput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [conflict, setConflict] = useState(false);
  const writing = useRef(false);
  const stale = (latest.version ?? 0) > (baseline.version ?? 0);
  const changed = baseline.version === null || requiresBrokerReview !== baseline.requiresBrokerReview || JSON.stringify(items) !== JSON.stringify(baseline.items);

  function updateItem(key: string, patch: Partial<ChecklistTemplateItem>) {
    setItems(current => current.map(item => item.templateKey === key ? { ...item, ...patch } : item));
    setError(null);
    setSuccess(null);
  }

  function addItem(stage: ActiveStage) {
    const templateKey = crypto.randomUUID();
    setItems(current => [...current, { templateKey, stage, label: "", helpText: "", required: true, attachmentRequired: false }]);
    setEditing(templateKey);
    setError(null);
    setSuccess(null);
  }

  function removeItem(key: string) {
    setItems(current => current.filter(item => item.templateKey !== key));
    setEditing(null);
    setError(null);
    setSuccess(null);
  }

  function prepareReview() {
    setSuccess(null);
    if (items.some(item => !item.label.trim())) {
      setError("Enter a label for each checklist item.");
      return;
    }
    const missing = ACTIVE_STAGES.find(stage => !items.some(item => item.stage === stage));
    if (missing) {
      setError(`Add at least one item to ${TRANSACTION_STAGE_LABELS[missing]}.`);
      return;
    }
    const parsed = publishChecklistTemplateSchema.safeParse({
      requestId: crypto.randomUUID(),
      expectedVersion: baseline.version,
      requiresBrokerReview,
      items: ACTIVE_STAGES.flatMap(stage => items.filter(item => item.stage === stage)),
    });
    if (!parsed.success) {
      setError("Review the checklist labels and guidance for valid text.");
      return;
    }
    setError(null);
    setReview(parsed.data);
  }

  function loadLatest() {
    setBaseline(latest);
    setItems(latest.items);
    setRequiresBrokerReview(latest.requiresBrokerReview);
    setEditing(null);
    setReview(null);
    setError(null);
    setConflict(false);
    setSuccess(null);
  }

  async function publish(retry = false) {
    if (!review || writing.current || (!retry && (stale || conflict))) return;
    writing.current = true;
    setBusy(true);
    onPendingChange(true);
    try {
      const published = await template.publish(review);
      setBaseline(published);
      setItems(published.items);
      setRequiresBrokerReview(published.requiresBrokerReview);
      setReview(null);
      setEditing(null);
      setError(null);
      setUncertain(false);
      setConflict(false);
      setSuccess(`${template.name} checklist version ${published.version} published.`);
    } catch (failure) {
      const versionConflict = (failure as { status?: number } | null)?.status === 409;
      setError(publicationError(failure));
      setUncertain(transactionWriteUncertain(failure));
      setConflict(versionConflict);
      if (versionConflict) onRefresh();
    } finally {
      writing.current = false;
      setBusy(false);
      onPendingChange(false);
    }
  }

  const viewItems = review?.items ?? items;
  const requiredCount = viewItems.filter(item => item.required).length;
  const fileCount = viewItems.filter(item => item.attachmentRequired).length;
  return <div className="space-y-5">
    <section className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-panel border border-border bg-tint text-muted-foreground" aria-hidden>
          <ClipboardCheck className="size-4" />
        </span>
        <div>
          <h3 className="text-base font-semibold">{review ? `Review ${template.name} checklist` : `${template.name} checklist`}</h3>
          <p className="mt-1 text-sm text-muted-foreground">Publish a version for newly created {template.name} transactions.</p>
        </div>
      </div>
      <Badge variant="outline">{baseline.version === null ? "Starter draft" : `${baseline.publishedAt ? "Published" : "Built-in"} v${baseline.version}`}</Badge>
    </section>

    {stale && <div className="space-y-3 rounded-panel border border-border bg-tint p-3">
      <p role="status" className="text-sm">Version {latest.version} is available. Your draft is still here.</p>
      {!uncertain && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={loadLatest}>Discard draft and load latest</Button>}
    </div>}

    {review ? <div className="space-y-4">
      <div className="rounded-panel border border-border bg-tint p-4">
        <p className="text-sm font-semibold">Version {(review.expectedVersion ?? 0) + 1} · {requiredCount} required items · {fileCount} file requirements</p>
        <p className="mt-1 text-sm text-muted-foreground">{review.requiresBrokerReview
          ? "The broker closes the file when they accept it."
          : "Agents can close after completing the checklist."}</p>
      </div>
      {ACTIVE_STAGES.map(stage => <section key={stage}>
        <h4 className="text-sm font-semibold">{TRANSACTION_STAGE_LABELS[stage]}</h4>
        <ul className="mt-1 space-y-1 text-sm text-muted-foreground">
          {viewItems.filter(item => item.stage === stage).map(item => <li key={item.templateKey} className="break-words">
            {item.label} · {item.required ? "Required" : "Optional"}{item.attachmentRequired && " · File required"}
            {item.helpText && <p className="pb-1 pl-2 text-xs [overflow-wrap:anywhere]">{item.helpText}</p>}
          </li>)}
        </ul>
      </section>)}
    </div> : <>
      <label className="flex cursor-pointer items-start gap-3 rounded-panel border border-border bg-tint p-4 text-sm">
        <Checkbox checked={requiresBrokerReview} onCheckedChange={checked => {
          setRequiresBrokerReview(checked === true);
          setSuccess(null);
        }} />
        <span>
          <span className="block font-semibold">Require broker review to close</span>
          <span className="mt-1 block text-muted-foreground">Agents submit the completed file. The broker reviews it and closes it by accepting.</span>
        </span>
      </label>
      <div className="space-y-4">
        {ACTIVE_STAGES.map(stage => <section key={stage} className="rounded-panel border border-border">
          <div className="flex flex-wrap items-center justify-between gap-1 border-b border-border px-3 py-2">
            <h4 className="text-sm font-semibold">{TRANSACTION_STAGE_LABELS[stage]}</h4>
            <Button type="button" variant="ghost" size="sm" aria-label={`Add item to ${TRANSACTION_STAGE_LABELS[stage]}`}
              disabled={items.length >= MAX_CHECKLIST_TEMPLATE_ITEMS} onClick={() => addItem(stage)}>
              <Plus aria-hidden /> Add item
            </Button>
          </div>
          <ul className="divide-y divide-border px-3">
            {items.filter(item => item.stage === stage).map(item => <li key={item.templateKey} className="py-3">
              {editing === item.templateKey
                ? <ChecklistItemEditor item={item} onChange={patch => updateItem(item.templateKey, patch)} onDone={() => setEditing(null)} onRemove={() => removeItem(item.templateKey)} />
                : <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium [overflow-wrap:anywhere]">{item.label || "Untitled item"}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{item.required ? "Required" : "Optional"}{item.attachmentRequired && " · File required"}</p>
                  </div>
                  <Button type="button" variant="ghost" size="sm" aria-label={`Edit ${item.label || "untitled item"}`} onClick={() => setEditing(item.templateKey)}>Edit</Button>
                </div>}
            </li>)}
          </ul>
        </section>)}
      </div>
    </>}

    <div className="space-y-2 border-t border-border pt-4">
      {error && <p role="alert" className="text-sm">{error}</p>}
      {success && <p role="status" className="text-sm">{success}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {review && !uncertain && <Button type="button" variant="outline" disabled={busy} onClick={() => { setReview(null); setError(null); }}>Back to editing</Button>}
        {review
          ? <Button type="button" disabled={busy || (!uncertain && (stale || conflict))} onClick={() => void publish(uncertain)}>
            {busy ? "Publishing…" : uncertain ? "Check publication result" : `Publish ${template.name} checklist`}
          </Button>
          : <Button type="button" disabled={!changed || stale || conflict} onClick={prepareReview}>Review {template.name} checklist</Button>}
      </div>
    </div>
  </div>;
}

function ChecklistItemEditor({ item, onChange, onDone, onRemove }: {
  item: ChecklistTemplateItem;
  onChange: (patch: Partial<ChecklistTemplateItem>) => void;
  onDone: () => void;
  onRemove: () => void;
}) {
  return <div className="space-y-3 rounded-panel bg-tint p-3">
    <label className="grid gap-1.5 text-sm font-medium">Item label
      <Input autoFocus value={item.label} maxLength={MAX_CHECKLIST_TEMPLATE_LABEL} onChange={event => onChange({ label: event.target.value })} />
    </label>
    <label className="grid gap-1.5 text-sm font-medium">Agent guidance
      <Textarea value={item.helpText} rows={2} maxLength={MAX_CHECKLIST_TEMPLATE_HELP} onChange={event => onChange({ helpText: event.target.value })}
        placeholder="Describe the information or file the agent should review." />
    </label>
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5 text-sm font-medium">
        <p>Stage</p>
        <Select value={item.stage} onValueChange={stage => onChange({ stage: stage as ActiveStage })}>
          <SelectTrigger aria-label="Checklist item stage"><SelectValue /></SelectTrigger>
          <SelectContent>{ACTIVE_STAGES.map(stage => <SelectItem key={stage} value={stage}>{TRANSACTION_STAGE_LABELS[stage]}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="space-y-2 self-end">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={item.required} onCheckedChange={checked => onChange({ required: checked === true })} /> Required checklist item
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={item.attachmentRequired} onCheckedChange={checked => onChange({ attachmentRequired: checked === true })} /> Require an attachment
        </label>
      </div>
    </div>
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="ghost" size="sm" onClick={onRemove}>Remove item</Button>
      <Button type="button" variant="outline" size="sm" onClick={onDone}>Done editing item</Button>
    </div>
  </div>;
}
