"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowUpRight, Check, ClipboardCheck, ListTodo } from "lucide-react";
import { useHomeMetrics } from "./metrics-provider";
import { dueText, greetingParts } from "./hero-text";
import { attentionGapNotice, attentionIsOverdue, attentionTotal } from "@/lib/metrics/attention";
import { getBrokerReviewQueue } from "@/lib/data/adapters/transaction-workspace";
import { useQuery } from "@/lib/data/hooks";
import { useSessionUser } from "@/components/layout/session-user";
import { canReviewTransactionClosings } from "@/lib/transactions/closing-review-domain";
import { IconWell } from "@/components/ui/icon-well";

/** A factual queue summary. An empty schedule is not a deal-health claim. */
function AttentionSummary() {
  const { metrics, error } = useHomeMetrics();

  if (error) {
    return <p className="text-sm text-muted-foreground">Metrics could not be loaded. Refresh to retry.</p>;
  }
  if (!metrics) {
    return (
      <div aria-hidden className="flex items-center gap-3">
        <div className="h-10 w-10 animate-pulse rounded-panel bg-tint" />
        <div className="space-y-2">
          <div className="h-3 w-32 animate-pulse rounded bg-tint" />
          <div className="h-3 w-44 animate-pulse rounded bg-tint" />
        </div>
      </div>
    );
  }

  const group = metrics.attention;
  if (group.availability !== "available") {
    return <p className="text-sm text-muted-foreground">The attention queue is not available right now.</p>;
  }

  const items = group.data.items;
  const gap = attentionGapNotice(group.data);
  const total = attentionTotal(group.data);
  if (items.length === 0 && gap) {
    // One domain failed: an empty list here is not "nothing due".
    return (
      <div role="status" className="flex items-center gap-3">
        <IconWell icon={AlertTriangle} />
        <div>
          <p className="text-sm font-semibold">Attention queue incomplete</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{gap}</p>
        </div>
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="flex items-center gap-3">
        <IconWell icon={Check} />
        <div>
          <p className="text-sm font-semibold">No scheduled items due</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Deadlines and follow-ups appear here.</p>
        </div>
      </div>
    );
  }

  const next = items[0];
  return (
    <Link href={next.href} className="group flex min-h-11 items-center gap-3 rounded-panel text-left">
      <IconWell icon={ListTodo} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">
          {total} {total === 1 ? "item needs" : "items need"} attention
          {group.data.overdueCount > 0 ? ` · ${group.data.overdueCount} overdue` : ""}
        </span>
        <span className="mt-1 block truncate text-xs text-muted-foreground">{next.subject} · {attentionIsOverdue(next) && next.daysAway === 0 ? "Overdue today" : dueText(next.daysAway)}</span>
        {next.purpose && <span className="mt-1 block truncate text-xs text-muted-foreground">{next.label} · {next.purpose}</span>}
        {gap && <span className="mt-1 block text-xs text-status-warn">{gap}</span>}
      </span>
      <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" aria-hidden />
    </Link>
  );
}

function BrokerReviewSummary({ showQueue }: { showQueue: boolean }) {
  const { data, error, refetch } = useQuery(getBrokerReviewQueue);
  React.useEffect(() => {
    window.addEventListener("focus", refetch);
    return () => window.removeEventListener("focus", refetch);
  }, [refetch]);
  const items = error ? [] : data?.items ?? [];
  const followUps = error ? [] : data?.mine ?? [];
  if (!showQueue && !followUps.length) return null;
  const statusCopy = {
    returned: "Broker requested changes",
    pending: "Pending broker review",
    needs_resubmission: "Resubmit for broker review",
  };
  return (
    <div className="mt-3 space-y-1.5 border-t border-border pt-3">
      {showQueue && (
        <Link href="/transactions?worklist=broker-review" className="group flex min-h-11 items-center gap-3 rounded-panel p-2 transition-colors hover:bg-tint">
          <IconWell icon={ClipboardCheck} />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">Broker review</span>
            <span className="block text-xs text-muted-foreground">
              {error ? "Open queue to retry" : !data ? "Loading pending files…" : items.length
                ? `${items.length}${items.length === 100 ? "+" : ""} ${items.length === 1 ? "file needs" : "files need"} broker review`
                : "No pending reviews"}
            </span>
          </span>
          <ArrowUpRight size={14} className="shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden />
        </Link>
      )}
      {followUps.map(item => (
        <Link key={item.transactionId} href={`/transactions/${encodeURIComponent(item.transactionId)}#closing-review`} className="flex min-h-11 items-center gap-2 rounded-panel px-2 py-1 transition-colors hover:bg-tint">
          <ClipboardCheck size={16} className="shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">{statusCopy[item.status]}</span>
            <span className="block truncate text-xs text-muted-foreground">{item.address}</span>
          </span>
          <ArrowUpRight size={14} className="shrink-0" aria-hidden />
        </Link>
      ))}
    </div>
  );
}

/** Compact welcome, real identity and a queue summary; operations lead the page. */
export function HomeHero({ greetingName, roleLabel }: {
  greetingName: string | null;
  roleLabel: string | null;
}) {
  const role = useSessionUser().role;
  const { lead, name } = greetingParts(greetingName);
  const [today, setToday] = React.useState<string | null>(null);
  React.useEffect(() => {
    setToday(new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }));
  }, []);

  return (
    <section
      aria-labelledby="home-welcome"
      className="mb-5 grid items-center gap-4 border-b border-border pb-5 pt-1 md:grid-cols-[minmax(0,1fr)_minmax(17rem,22rem)] md:gap-8"
    >
      <div className="min-w-0">
        <p className="text-micro mb-2.5 flex items-center gap-2.5">
          <span className="h-px w-5 bg-foreground" aria-hidden />
          My FortMark{roleLabel ? ` / ${roleLabel}` : ""}
        </p>
        <h1 id="home-welcome" className="break-words text-[34px] font-semibold leading-[1.12] tracking-[-0.04em] sm:text-[40px] xl:text-[46px]">
          <span className="fm-rise inline-block">{lead}</span>
          {name && <>{" "}<span className="fm-rise fm-rise-delay-1 inline-block">{name}</span></>}
        </h1>
        <p className="mt-2.5 min-h-5 text-[13px] leading-relaxed text-muted-foreground">
          {today ? `${today} · ` : ""}Your business at a glance.
        </p>
      </div>
      <aside aria-label="Needs attention summary" className="min-w-0 border-t border-border pt-4 md:border-l md:border-t-0 md:pl-7 md:pt-0">
        <AttentionSummary />
        {role !== "Member" && <BrokerReviewSummary showQueue={canReviewTransactionClosings(role)} />}
      </aside>
    </section>
  );
}
