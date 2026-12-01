"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight, ClipboardCheck, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { IconWell } from "@/components/ui/icon-well";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { getBrokerReviewQueue } from "@/lib/data/adapters/transaction-workspace";
import { useSessionUser } from "@/components/layout/session-user";
import { useQuery } from "@/lib/data/hooks";
import { reviewTimestamp, transactionFailure } from "./workspace-state";
import { SIDE_LABELS } from "./txn-shared";
import { BROKER_ATTENTION_PATH } from "./broker-attention-navigation";

const QUEUE_ROUTE = "/transactions?worklist=broker-review";

export function BrokerReviewQueue() {
  const [side, setSide] = useState("all");
  const { data, error, loading, refetch } = useQuery(getBrokerReviewQueue);
  const items = data?.items.filter(item => side === "all" || item.side === side) ?? [];
  const isAdmin = useSessionUser().role === "Admin";
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border p-4 sm:p-5">
        <div className="flex min-w-0 items-start gap-3">
          <IconWell icon={ClipboardCheck} />
          <div className="min-w-0">
            <h2 className="font-semibold tracking-tight">Broker review queue</h2>
            <p className="mt-1 text-sm text-muted-foreground">{isAdmin ? "Submitted Buyer and Listing closing packets and requests to reopen closed transactions." : "Each Buyer or Listing transaction appears as one closing packet after the agent submits it."}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="ghost" size="sm"><Link href={BROKER_ATTENTION_PATH}>Broker attention</Link></Button>
          <Select value={side} onValueChange={setSide}>
            <SelectTrigger aria-label="Filter broker reviews by side" className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All sides</SelectItem>
              <SelectItem value="buyer">Buyer side</SelectItem>
              <SelectItem value="listing">Listing side</SelectItem>
            </SelectContent>
          </Select>
          <Button type="button" size="icon" variant="outline" aria-label="Refresh broker review queue" disabled={loading} onClick={refetch}>
            <RefreshCw aria-hidden />
          </Button>
        </div>
      </div>
      {error ? (
        <p className="p-4 text-sm text-muted-foreground sm:p-5" role="alert">{transactionFailure(error)}</p>
      ) : !data && loading ? (
        <div className="space-y-3 p-4 sm:p-5" aria-label="Loading broker review queue" aria-busy="true"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
      ) : items.length ? (
        <ul aria-label="Pending broker reviews" className="divide-y divide-border">
          {items.map(item => (
            <li key={item.id}>
              <Link
                href={`/transactions/${encodeURIComponent(item.transactionId)}?${new URLSearchParams({ from: QUEUE_ROUTE })}${item.kind === "closing" ? "#document-center" : "#reopen-review"}`}
                className="grid min-w-0 gap-2 p-4 transition-colors hover:bg-tint focus-visible:bg-tint focus-visible:outline-none sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-5 sm:px-5"
              >
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold">{item.address}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{[SIDE_LABELS[item.side], item.agentName, reviewTimestamp(item.submittedAt)].filter(Boolean).join(" · ")}</p>
                </div>
                <Badge variant="outline" className="w-fit">{item.kind === "closing" ? "Closing review" : "Reopen request"}</Badge>
                <span className="flex items-center gap-1.5 text-xs font-medium">{item.kind === "closing" ? "Open closing packet" : "Review request"}<ArrowUpRight size={14} aria-hidden /></span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="p-6 sm:p-8">
          <p className="text-sm font-medium">{side === "all" ? "No pending reviews" : "No pending reviews for this side"}</p>
          {side === "all" ? <p className="mt-1 text-sm text-muted-foreground">{isAdmin ? "Submitted closing packets and reopen requests will appear here." : "Closing packets appear here when agents submit them."}</p>
            : <Button type="button" variant="ghost" size="sm" className="-ml-3 mt-1" onClick={() => setSide("all")}>Show all sides</Button>}
        </div>
      )}
    </Card>
  );
}
