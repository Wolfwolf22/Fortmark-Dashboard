/**
 * Transactions adapter — the browser's view of the deal domain.
 *
 * The server decides the source (the database or the labelled sample set)
 * and this module asks it once. In `db` mode every read and write is a call
 * to the transactions routes; in `sample` mode the same contract is served
 * locally so quick-create and drag-to-advance keep working in memory. The
 * board, table and drawer see one shape either way, and every row carries
 * the `source` it came from.
 */
import { format } from "date-fns";
import { apiPath } from "@/lib/routes";
import {
  createSampleTransaction,
  getSampleTransaction,
  listSampleTransactions,
} from "../sample-transactions";
import { bumpDataVersion } from "../store";
import type {
  DateRange,
  Transaction,
  TransactionFilters,
  TransactionStage,
} from "../types";
import { delay } from "./latency";
import type { CloseAcknowledgement } from "../../transactions/close-acknowledgement";
import { calendarDayIso } from "../../transactions/calendar-days";

/** A failed call, carrying the server's coarse reason for the UI to name. */
export class TransactionsError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number) {
    super(`Transactions request failed (${status}: ${code})`);
    this.name = "TransactionsError";
    this.code = code;
    this.status = status;
  }
}

type Source = "db" | "sample";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const send = () => fetch(apiPath(path), {
    ...init,
    headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
  });
  let response: Response;
  if (!init?.method || init.method === "GET") { let first: Response | null = null; try { first = await send(); } catch { /* One safe read retry. */ } response = !first || first.status === 502 || first.status === 504 ? await send() : first; } else response = await send();
  if (!response.ok) {
    let code = "unknown";
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string") code = body.error;
    } catch {
      // A non-JSON failure body is still a failure; the status says enough.
    }
    throw new TransactionsError(code, response.status);
  }
  return (await response.json()) as T;
}

let sourcePromise: Promise<Source> | null = null;

export function getTransactionSource(): Promise<Source> {
  if (!sourcePromise) {
    sourcePromise = request<{ source: Source }>("/api/transactions/source")
      .then((r) => r.source)
      .catch((error) => {
        sourcePromise = null;
        throw error;
      });
  }
  return sourcePromise;
}

/** Deals relevant to a reporting period (entered contract or closing within it). */
export async function getTransactions(
  filters?: TransactionFilters,
  range?: DateRange
): Promise<Transaction[]> {
  return (await getTransactionPage(filters, range)).items;
}

/**
 * The same list, with whether the server's row cap cut it short. A screen
 * that can be truncated reads this one so it can say so.
 */
export async function getTransactionPage(
  filters?: TransactionFilters,
  range?: DateRange
): Promise<{ items: Transaction[]; truncated: boolean }> {
  if ((await getTransactionSource()) === "sample") {
    await delay();
    if(filters?.deleted)return { items: [], truncated: false };
    return { items: listSampleTransactions(filters, range), truncated: false };
  }
  const fields: Record<string, string> = {};
  if (filters?.stage?.length) fields.stage = filters.stage.join(",");
  if (filters?.side?.length) fields.side = filters.side.join(",");
  if(filters?.deleted)fields.deleted="1";
  if (filters?.query) fields.q = filters.query;
  // The calendar days the person picked, at noon UTC: the same day in every
  // US timezone, so the server's business-day reading cannot move an edge.
  if (range) {
    fields.from = calendarDayIso(format(range.from, "yyyy-MM-dd"))!;
    fields.to = calendarDayIso(format(range.to, "yyyy-MM-dd"))!;
  }

  // A deal search term is a property address. It never travels in a URL, for
  // the same reason a contact's name does not — see the POST search route.
  const { items, truncated } = filters?.query
    ? await request<{ items: Transaction[]; truncated?: boolean }>("/api/transactions/search", {
        method: "POST",
        body: JSON.stringify(fields),
      })
    : await request<{ items: Transaction[]; truncated?: boolean }>(
        `/api/transactions${new URLSearchParams(fields).toString() ? `?${new URLSearchParams(fields)}` : ""}`
      );
  return { items, truncated: truncated === true };
}

export async function getTransaction(id: string): Promise<Transaction | undefined> {
  if ((await getTransactionSource()) === "sample") {
    await delay(120);
    return getSampleTransaction(id);
  }
  try {
    const { transaction } = await request<{ transaction: Transaction }>(
      `/api/transactions/${encodeURIComponent(id)}`
    );
    return transaction;
  } catch (error) {
    if (error instanceof TransactionsError && error.status === 404) return undefined;
    throw error;
  }
}

/**
 * Kanban drag-to-advance and the drawer's advance button write here.
 *
 * A move the lifecycle refuses throws `invalid_transition` so the board can
 * snap the card back; it is never silently ignored.
 */
export async function updateTransactionStage(
  id: string,
  stage: TransactionStage,
  options?: { requestId: string; expectedUpdatedAt: string; closeAcknowledgement?:CloseAcknowledgement; reason?:string }
): Promise<Transaction | undefined> {
  if ((await getTransactionSource()) === "sample") {
    throw new TransactionsError("sample_read_only", 403);
  }
  if (!options) throw new TransactionsError("revision_required", 400);
  try {
    const { transaction } = await request<{ transaction: Transaction }>(
      `/api/transactions/${encodeURIComponent(id)}/stage`,
      { method: "POST", body: JSON.stringify({ stage, ...options }) }
    );
    return transaction;
  } finally { bumpDataVersion(); }
}

interface TransactionCreateBase { requestId?:string; address:string; clientName:string; contactId?:string }
export type QuickCreateTransactionInput=TransactionCreateBase & (
 | {side:"gc";city?:never;contractPrice?:never;closeDate?:never}
 | {side:Exclude<Transaction["side"],"gc">;city:string;contractPrice:number;closeDate?:string;listingGoLiveDate?:string;listingExpirationDate?:string}
);

export async function createTransaction(input: QuickCreateTransactionInput): Promise<Transaction> {
  if ((await getTransactionSource()) === "sample") {
    await delay(220);
    return createSampleTransaction(input);
  }
  if(input.side === "gc") {
    try { return (await request<{transaction:Transaction}>("/api/transactions", {method:"POST",body:JSON.stringify({requestId:input.requestId??crypto.randomUUID(),side:"gc",transactionType:"general_contractor",addressLine1:input.address,...(input.contactId?{contactId:input.contactId}:{clientName:input.clientName})})})).transaction; }
    finally { bumpDataVersion(); }
  }
  const closingDate = input.closeDate ? input.closeDate.slice(0, 10) : undefined;
  const clientRole =
    input.side === "listing" ? "seller" : input.side === "landlord" ? "landlord" : input.side === "tenant" ? "tenant" : "buyer";
  try {
  const { transaction } = await request<{ transaction: Transaction }>("/api/transactions", {
    method: "POST",
    body: JSON.stringify({
      requestId: input.requestId ?? crypto.randomUUID(),
      transactionType: input.side === "landlord" || input.side === "tenant" ? "residential_lease" : "residential_sale",
      side: input.side,
      addressLine1: input.address,
      city: input.city,
      contractPriceCents: Math.round(input.contractPrice * 100),
      closingDate,
      ...(input.listingGoLiveDate?{listingGoLiveDate:input.listingGoLiveDate}:{}),...(input.listingExpirationDate?{listingExpirationDate:input.listingExpirationDate}:{}),
      ...(input.contactId ? { contactId: input.contactId } : {}),
      parties:
        !input.contactId && input.clientName.trim()
          ? [{ role: clientRole, displayName: input.clientName.trim(), isPrimary: true }]
          : [],
    }),
  });
  return transaction;
  } finally { bumpDataVersion(); }
}
