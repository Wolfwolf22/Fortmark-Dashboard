"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUpRight, CalendarClock, ClipboardCheck, ListChecks, RefreshCw, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { IconWell } from "@/components/ui/icon-well";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { useQuery } from "@/lib/data/hooks";
import { getBrokerAttention } from "@/lib/data/adapters/transaction-workspace";
import { TRANSACTION_STAGE_LABELS } from "@/lib/data/types";
import type { BrokerAttentionItem } from "@/lib/transactions/broker-attention-domain";
import { formatTransactionDay } from "@/lib/transactions/calendar-days";
import { cn } from "@/lib/utils";
import { BROKER_ATTENTION_PATH, checklistItemAnchor, deadlineAnchor } from "./broker-attention-navigation";
import { SIDE_LABELS } from "./txn-shared";
import { dueDescription, reviewTimestamp } from "./workspace-state";

const ISSUE_META = {
  overdue_deadline: { title: "Overdue deadlines", label: "Overdue", action: "Open deadline", Icon: CalendarClock, tone: "bad" },
  incomplete_checklist: { title: "Incomplete closing checklists", label: "Incomplete", action: "Open checklist", Icon: ListChecks, tone: "warn" },
  returned_file: { title: "Returned closing packets", label: "Returned", action: "Open broker feedback", Icon: RotateCcw, tone: "warn" },
} as const;

type IssueKind = BrokerAttentionItem["kind"];
const issueKinds = Object.keys(ISSUE_META) as IssueKind[];

function attentionPath(agent: string, issue: IssueKind | "all") {
  const path = new URLSearchParams();
  if (agent !== "all") path.set("agent", agent);
  if (issue !== "all") path.set("issue", issue);
  return path.size ? `${BROKER_ATTENTION_PATH}&${path}` : BROKER_ATTENTION_PATH;
}

function issueDetails(item: BrokerAttentionItem, today: Date) {
  if (item.kind === "overdue_deadline") return {
    title: item.label,
    details: `Due ${formatTransactionDay(item.dueDate)} · ${dueDescription(item.dueDate, today)}`,
    target: deadlineAnchor(item.id),
  };
  if (item.kind === "incomplete_checklist") {
    const details = [
      item.closingDate && `Closes ${formatTransactionDay(item.closingDate)}`,
      item.missingCount > 0 && `${item.missingCount} required ${item.missingCount === 1 ? "item" : "items"} left`,
      item.missingStageCount > 0 && `${item.missingStageCount} missing checklist ${item.missingStageCount === 1 ? "stage" : "stages"}`,
    ].filter(Boolean).join(" · ");
    return {
      title: item.label, details,
      target: item.id === item.transactionId ? "transaction-checklist" : checklistItemAnchor(item.id),
    };
  }
  return {
    title: "Agent corrections requested",
    details: `Returned ${reviewTimestamp(item.returnedAt)}`,
    target: "closing-review",
  };
}

function IssueRow({ item, today, returnPath }: { item: BrokerAttentionItem; today: Date; returnPath: string }) {
  const meta = ISSUE_META[item.kind];
  const { title, details, target } = issueDetails(item, today);
  const href = `/transactions/${encodeURIComponent(item.transactionId)}?${new URLSearchParams({ from: returnPath })}#${encodeURIComponent(target)}`;
  return (
    <li>
      <Link
        href={href}
        prefetch={false}
        className="group grid min-w-0 gap-2 px-4 py-3.5 transition-colors hover:bg-tint focus-visible:bg-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4 sm:px-5"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <p className="break-words text-sm font-semibold">{item.address}</p>
            <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
          </div>
          <p className="mt-1 break-words text-sm text-foreground/90">{title}</p>
          <p className="mt-0.5 break-words text-xs leading-relaxed text-muted-foreground">
            {[SIDE_LABELS[item.side], TRANSACTION_STAGE_LABELS[item.stage], details].filter(Boolean).join(" · ")}
          </p>
        </div>
        <span className="flex items-center gap-1.5 text-xs font-medium sm:justify-end">{meta.action}<ArrowUpRight size={14} aria-hidden="true" /></span>
      </Link>
    </li>
  );
}

export function BrokerAttentionView() {
  const router = useRouter();
  const params = useSearchParams();
  const agent = params.get("agent") || "all";
  const requestedIssue = params.get("issue");
  const issue = issueKinds.find(kind => kind === requestedIssue) ?? "all";
  const { data, error, loading, refetch } = useQuery(getBrokerAttention);
  const items = error ? [] : data?.items ?? [];
  const groups = new Map<string, { id: string; name: string; items: BrokerAttentionItem[] }>();
  for (const item of items) {
    const group = groups.get(item.agentId);
    if (group) group.items.push(item);
    else groups.set(item.agentId, { id: item.agentId, name: item.agentName, items: [item] });
  }
  const agents = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const agentScope = agents.filter(group => agent === "all" || agent === group.id);
  const scopedItems = agentScope.flatMap(group => group.items);
  const visible = agentScope.map(group => ({
    ...group, items: group.items.filter(item => issue === "all" || item.kind === issue),
  })).filter(group => group.items.length > 0);
  const visibleCount = visible.reduce((count, group) => count + group.items.length, 0);
  const today = data ? new Date(`${data.today}T12:00:00Z`) : new Date();
  const returnPath = attentionPath(agent, issue);

  function choose(nextAgent: string, nextIssue: IssueKind | "all") {
    router.replace(attentionPath(nextAgent, nextIssue), { scroll: false });
  }

  return (
    <section aria-labelledby="broker-attention-heading" className="min-w-0 space-y-4">
      <Card className="flex flex-wrap items-start justify-between gap-4 p-4 sm:p-5">
        <div className="flex min-w-0 items-start gap-3">
          <IconWell icon={ClipboardCheck} />
          <div className="min-w-0">
            <h2 id="broker-attention-heading" className="font-semibold tracking-tight">Needs attention by agent</h2>
            {data && !error && <p className="mt-1 max-w-xl text-sm leading-relaxed text-muted-foreground">
              Checklist coverage includes Closing prep, closings within the next {data.closingWindowDays} days, and scheduled closings already past due.
            </p>}
          </div>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <Select value={agent} onValueChange={value => choose(value, issue)} disabled={!data || Boolean(error)}>
            <SelectTrigger aria-label="Filter by assigned agent" className="min-h-10 w-full sm:w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All agents</SelectItem>
              {agent !== "all" && !groups.has(agent) && <SelectItem value={agent}>Selected agent</SelectItem>}
              {agents.map(group => <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button type="button" size="icon" variant="outline" className="h-10 w-10 shrink-0" onClick={refetch} disabled={loading} aria-label="Refresh broker attention">
            <RefreshCw aria-hidden="true" />
          </Button>
        </div>
      </Card>

      {error ? (
        <Card role="alert" className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
          <p className="text-sm">Broker attention could not be loaded. Refresh to try again.</p>
          <Button type="button" size="sm" variant="outline" onClick={refetch} disabled={loading}>Retry</Button>
        </Card>
      ) : !data ? (
        <div role="status" aria-label="Loading broker attention" aria-busy="true" className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">{issueKinds.map(kind => <Skeleton key={kind} className="h-24 rounded-card" />)}</div>
          <Skeleton className="h-36 rounded-card" />
        </div>
      ) : (
        <>
          <div role="group" aria-label="Filter by issue type" className="grid gap-3 sm:grid-cols-3">
            {issueKinds.map(kind => {
              const { Icon, title } = ISSUE_META[kind];
              const selected = issue === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => choose(agent, selected ? "all" : kind)}
                  className={cn("flex min-w-0 items-start gap-3 rounded-card border bg-card px-4 py-3.5 text-left shadow-card transition-colors hover:bg-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-5", selected ? "border-foreground/45 bg-tint" : "border-border")}
                >
                  <IconWell icon={Icon} />
                  <span className="min-w-0">
                    <span className="block text-xs font-medium leading-snug text-muted-foreground">{title}</span>
                    <span className="mt-1 block text-2xl font-semibold leading-none tabular">{scopedItems.filter(item => item.kind === kind).length}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {visibleCount} {visibleCount === 1 ? "issue" : "issues"} across {visible.length} {visible.length === 1 ? "agent" : "agents"}.
            </p>
            {issue !== "all" && <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => choose(agent, "all")}>Show all issues</Button>}
          </div>
          {data.hasMore && <p className="text-xs text-muted-foreground">Additional issues are available. Counts reflect the results shown in this worklist.</p>}
          {visible.length ? visible.map(group => (
            <Card key={group.id} className="overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-tint/50 px-4 py-3 sm:px-5">
                <h3 className="min-w-0 break-words text-sm font-semibold">{group.name}</h3>
                <p className="text-xs font-medium tabular text-muted-foreground">{group.items.length} {group.items.length === 1 ? "issue" : "issues"}</p>
              </div>
              <ul aria-label={`Issues assigned to ${group.name}`} className="divide-y divide-border">
                {group.items.map(item => <IssueRow key={`${item.kind}:${item.id}`} item={item} today={today} returnPath={returnPath} />)}
              </ul>
            </Card>
          )) : (
            <Card className="px-4">
              <EmptyState
                icon={ClipboardCheck}
                title={agent === "all" && issue === "all" ? "No transactions need attention" : "No issues match these filters"}
                action={agent !== "all" || issue !== "all" ? <Button type="button" size="sm" variant="outline" onClick={() => choose("all", "all")}>Clear filters</Button> : undefined}
              />
            </Card>
          )}
        </>
      )}
    </section>
  );
}
