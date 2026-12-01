import React from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppShell } from "@/components/layout/app-shell";
import { HomeHero } from "@/components/home/home-hero";
import { HomeMetricsProvider } from "@/components/home/metrics-provider";
import { BentoGrid } from "@/components/home/bento-grid";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { StatusPill } from "@/components/ui/status-pill";
import { PreviewNavigation, usePathname, useRouter, Link as PreviewLink } from "./next-stubs";
import { installPreviewTransport } from "./fixtures.mjs";
import { connectLayoutStorage } from "@/lib/stores/layout";
import { connectTransactionLayoutStorage } from "@/lib/stores/transaction-layout";
import { pageTitleFor } from "@/components/layout/nav-items";
import ListingsPage from "@/app/(app)/listings/page";
import ListingDetailPage from "@/app/(app)/listings/[id]/page";
import TransactionsPage from "@/app/(app)/transactions/page";
import TransactionFilePage from "@/app/(app)/transactions/[id]/page";
import ContactsPage from "@/app/(app)/contacts/page";
import PropertyListsPage from "@/app/(app)/property-lists/page";
import ShowingsPage from "@/app/(app)/showings/page";
import ShowingToursPage from "@/app/(app)/showing-tours/page";
import CalendarPage from "@/app/(app)/calendar/page";
import BuyerClosingPacket from "./buyer-closing-packet";
import { BUYER_PACKET_DOCUMENTS, sampleChecklistClosingPdfs } from "./buyer-packet-documents.mjs";
import { PREVIEW_WRITE_EVENT } from "./read-only.mjs";
import { sampleImportCsv } from "./import-merge-fixtures.mjs";
import {
  BROKER_ATTENTION_PILOT, BROKER_REVIEW_PATH, BUYER_DOCUMENTS_PILOT, closingReviewPilot, closingReviewPilots, startsAtBrokerReview,
} from "./listing-review-fixture.mjs";
import { setPreviewReviewRole } from "./sample-session.mjs";

const initialReviewRole = startsAtBrokerReview() ? "broker" : "agent";
setPreviewReviewRole(initialReviewRole);
installPreviewTransport();
// In-memory only: dragging in this review never touches account storage.
const values = new Map();
connectLayoutStorage({ getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) });
connectTransactionLayoutStorage({ getItem: key => values.get(`transaction:${key}`) || null, setItem: (key,value) => values.set(`transaction:${key}`,value), getSnapshot: () => ({phase:"ready",message:"Sample layout · memory only"}), subscribe: () => () => {}, load:async()=>{}, flush:async()=>{}, dirty:false });
function DesignSystem() {
  return <section className="space-y-8" aria-label="Design foundations">
    <div><p className="text-micro">FortMark workspace</p><h2 className="mt-3 text-3xl font-semibold tracking-tight">Design foundations</h2><p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">The same typography, surfaces and controls used throughout the dashboard. These examples use no live data.</p></div>
    <div className="grid gap-5 lg:grid-cols-2">
      <Card><CardHeader><CardTitle>Clear actions</CardTitle><CardDescription>One primary action, with quiet supporting controls.</CardDescription></CardHeader><CardContent className="flex flex-wrap gap-3"><Button>Save changes</Button><Button variant="outline">View details</Button><Button variant="secondary">Secondary</Button><Button variant="ghost">Cancel</Button><Button disabled>Unavailable</Button></CardContent></Card>
      <Card><CardHeader><CardTitle>Readable hierarchy</CardTitle><CardDescription>Archivo, disciplined spacing and clear secondary text.</CardDescription></CardHeader><CardContent><p className="text-micro">Brokerage overview</p><p className="mt-3 text-3xl font-semibold tracking-tight">Your business, clearly.</p><p className="mt-3 text-sm leading-relaxed text-muted-foreground">Supporting information stays readable in both light and dark themes.</p></CardContent></Card>
      <Card><CardHeader><CardTitle>Form controls</CardTitle><CardDescription>Visible boundaries and keyboard focus.</CardDescription></CardHeader><CardContent className="space-y-4"><div className="space-y-2"><Label htmlFor="preview-name">Display name</Label><Input id="preview-name" defaultValue="Sample Agent" /></div><div className="space-y-2"><Label htmlFor="preview-email">Email address</Label><Input id="preview-email" type="email" placeholder="name@example.com" /></div></CardContent></Card>
      <Card><CardHeader><CardTitle>Small, purposeful status</CardTitle><CardDescription>Restrained color identifies state without taking over the interface.</CardDescription></CardHeader><CardContent className="flex flex-wrap items-start gap-3"><StatusPill tone="good">Active</StatusPill><StatusPill tone="warn">Due soon</StatusPill><StatusPill tone="bad">Overdue</StatusPill><StatusPill tone="neutral">Not set</StatusPill><Badge variant="outline">Listing side</Badge></CardContent></Card>
    </div>
  </section>;
}

function Content({ roleLabel }) {
  const route = usePathname();
  const packetRoute = route === "/documents" || route === "/transactions/sample-buyer-documents" || route === `/transactions/${BUYER_DOCUMENTS_PILOT.id}`;
  if (packetRoute && closingReviewPilot() === BUYER_DOCUMENTS_PILOT) return <BuyerClosingPacket transactionId={BUYER_DOCUMENTS_PILOT.id} />;
  if (route === "/") return <HomeMetricsProvider><HomeHero greetingName="Sample" roleLabel={roleLabel} /><BentoGrid /></HomeMetricsProvider>;
  if (route === "/listings") return <ListingsPage />;
  if (route.startsWith("/listings/")) return <ListingDetailPage />;
  if (route === "/transactions") return <TransactionsPage />;
  if (route.startsWith("/transactions/")) return <TransactionFilePage />;
  if (route === "/contacts") return <ContactsPage />;
  if (route === "/property-lists") return <PropertyListsPage />;
  if (route === "/showings") return <ShowingsPage />;
  if (route === "/showing-tours") return <ShowingToursPage />;
  if (route === "/calendar") return <CalendarPage />;
  if (route === "/settings") return <DesignSystem />;
  return <Card className="p-8"><p className="text-micro">Design preview</p><h2 className="mt-3 text-3xl font-semibold tracking-tight">{pageTitleFor(route)}</h2><p className="mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground">This preview covers the shared identity and Home layout. This destination is shown to verify navigation, active states and shared styling. Production workflows and records are not connected.</p><Button className="mt-6" onClick={() => window.history.back()}>Go back</Button></Card>;
}

function PreviewControls({ reviewRole, onReviewRoleChange }) {
  const route = usePathname();
  const router = useRouter();
  const transactionsRoute = route === "/transactions" || route.startsWith("/transactions/");
  const scenario = new URLSearchParams(window.location.search).get("scenario") || "records";
  const interactive = scenario === "interactive";
  const pilot = closingReviewPilot();
  const buyerDocuments = pilot === BUYER_DOCUMENTS_PILOT;
  const brokerAttention = pilot === BROKER_ATTENTION_PILOT;
  const [writeBlocked, setWriteBlocked] = React.useState(false);
  React.useEffect(() => {
    const blocked = () => setWriteBlocked(true);
    window.addEventListener(PREVIEW_WRITE_EVENT, blocked);
    return () => window.removeEventListener(PREVIEW_WRITE_EVENT, blocked);
  }, []);
  return <>
    <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-2 border-b border-border bg-card px-4 py-2 text-center text-xs text-muted-foreground">
      <span className="font-semibold text-foreground">{interactive ? "Interactive samples" : "Design preview"}</span><span aria-hidden>·</span>
      <span>{interactive ? "Changes stay in memory. Reload resets. No live services." : "Read-only sample data. No live accounts or services."}</span>
      <PreviewLink href="/settings" className="ml-1 font-semibold text-foreground underline underline-offset-4">View foundations</PreviewLink>
      {route === "/contacts" && <PreviewLink href="/contacts?open=sample-long-history" className="font-semibold text-foreground underline underline-offset-4">Long history case</PreviewLink>}
      {route === "/showings" && <PreviewLink href="/showings?showing=84000000-0000-4000-8000-000000000101" className="font-semibold text-foreground underline underline-offset-4">Six-stop sample tour</PreviewLink>}
      {route === "/showing-tours" && <PreviewLink href="/showing-tours?tour=86000000-0000-4000-8000-000000000001" className="font-semibold text-foreground underline underline-offset-4">Saturday buyer tour</PreviewLink>}
      {route === "/contacts" && <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(sampleImportCsv)}`} download="fortmark-synthetic-contacts.csv" className="font-semibold text-foreground underline underline-offset-4">Sample CSV</a>}
      {interactive && <button type="button" className="font-semibold text-foreground underline underline-offset-4" onClick={() => window.location.reload()}>Reset samples</button>}
      {transactionsRoute && interactive && !pilot && [...closingReviewPilots, BROKER_ATTENTION_PILOT].map(example => {
        const startsWithBroker = example === BUYER_DOCUMENTS_PILOT || example === BROKER_ATTENTION_PILOT;
        return <a key={example.key} href={`/preview?view=${encodeURIComponent(example.path)}&scenario=interactive&pilot=${example.key}${startsWithBroker ? "&start=broker" : ""}${example.checklistDocuments ? "#document-center" : ""}`} className="font-semibold text-foreground underline underline-offset-4">{startsWithBroker || example.checklistDocuments ? example.label : `${example.label} review pilot`}</a>;
      })}
      {pilot && !brokerAttention && <PreviewLink href={pilot.path} className="font-semibold text-foreground underline underline-offset-4">{buyerDocuments ? "Document Center" : "Pilot transaction"}</PreviewLink>}
      {pilot && <Button type="button" size="sm" variant="outline" onClick={() => {
        if (reviewRole !== "admin") onReviewRoleChange("broker");
        router.push(brokerAttention ? BROKER_ATTENTION_PILOT.path : BROKER_REVIEW_PATH);
      }}>Open broker view</Button>}
      {pilot && <label className="ml-2 flex items-center gap-2">
        Preview role
        <select aria-label="Preview role" value={reviewRole} className="rounded border border-input bg-card px-2 py-1 text-foreground" onChange={event => onReviewRoleChange(event.target.value)}>
          <option value="agent">{buyerDocuments ? "Mock Agent" : "Agent"}</option>
          <option value="broker">Broker</option>
          <option value="admin">Admin</option>
        </select>
      </label>}
      {(transactionsRoute || ["/contacts", "/property-lists", "/showings", "/showing-tours", "/calendar"].includes(route)) && <label className="ml-2 flex items-center gap-2">Preview data
        <select aria-label={route === "/calendar" ? "Preview calendar data" : route === "/contacts" ? "Preview contact data" : route === "/property-lists" ? "Preview property-list data" : route === "/showing-tours" ? "Preview saved-tour data" : route === "/showings" ? "Preview showing data" : "Preview transaction data"} value={scenario} className="rounded border border-input bg-card px-2 py-1 text-foreground" onChange={event => {
          const url = new URL(window.location.href);
          url.searchParams.set("scenario", event.target.value);
          url.searchParams.delete("pilot");
          url.searchParams.delete("start");
          window.location.assign(url);
        }}>
          <option value="records">Records</option>
          {route === "/contacts" && <option value="empty">Empty contact book</option>}
          {(transactionsRoute || route === "/contacts" || route === "/calendar") && <option value="unavailable">{route === "/calendar" ? "First deadline source unavailable" : "First request unavailable"}</option>}
          {transactionsRoute && <option value="conflict">Remote file change (409)</option>}
          {route === "/contacts" && <option value="conflict">Remote change on save (409)</option>}
          {route === "/property-lists" && <option value="conflict">Remote research change (409)</option>}
          {(transactionsRoute || route === "/contacts" || route === "/property-lists" || route === "/showings" || route === "/showing-tours" || route === "/calendar" || interactive) && <option value="interactive">Interactive samples</option>}
        </select>
      </label>}
    </div>
    {pilot?.checklistDocuments && <section aria-label="Checklist file sample" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-border bg-card px-4 py-2 text-center text-xs leading-relaxed text-muted-foreground">
      <span>The final checklist item already has a sample settlement PDF.</span>
      <PreviewLink href={`${pilot.path}#transaction-checklist`} className="font-semibold text-foreground underline underline-offset-4">Go to stage checklist</PreviewLink>
      {sampleChecklistClosingPdfs(pilot.side).map((file, index) => (
        <a key={file.filename} href={`data:application/pdf,${encodeURIComponent(file.text)}`} download={file.filename} className="font-semibold text-foreground underline underline-offset-4">
          {index ? "Revised sample PDF" : "Original sample PDF"}
        </a>
      ))}
    </section>}
    {pilot && !brokerAttention && !buyerDocuments && !pilot.checklistDocuments && <p role="status" className="border-b border-border bg-card px-4 py-2 text-center text-xs leading-relaxed text-muted-foreground">
      {reviewRole === "agent" ? "Complete the checklist, enter the actual closing date, and acknowledge the sample closing terms to submit."
        : "Review the agent’s actual closing date before accepting and closing the file. Switch to Agent to address returns."}{" "}
      <span className="inline-flex flex-wrap gap-x-2">
        {BUYER_PACKET_DOCUMENTS.map((file, index) => (
          <a key={file.filename} href={`data:application/pdf,${encodeURIComponent(file.text)}`} download={file.filename} className="font-semibold text-foreground underline underline-offset-4">
            {index ? "Revised sample PDF" : "Original sample PDF"}
          </a>
        ))}
      </span>
    </p>}
    {interactive && !pilot && <p role="status" className="border-b border-border bg-card px-4 py-2 text-center text-xs leading-relaxed text-muted-foreground">
      Contact stages, next actions, needs, client information, property lists, showings, saved tours, transactions, personal calendar items, color labels, calendar reschedules, CSV import and duplicate merges can save these synthetic samples. Other writes remain blocked. Reload or Reset samples discards every change.
      {route === "/showing-tours" && <span className="ml-1">Sample addresses: Sample FortMark office, Sample client meeting point, Sample coastal meeting point.</span>}
      {(route === "/contacts" || route === "/property-lists") && <span className="ml-1">Property list examples: SAMPLE-002 and SAMPLE-003. Fictional MLS references only.</span>}
    </p>}
    {route === "/contacts" && scenario === "conflict" && <p role="status" className="border-b border-border bg-card px-4 py-2 text-center text-xs leading-relaxed text-muted-foreground">
      Conflict rehearsal: change a sample contact's Company or next action, or review a duplicate merge, then save. The refused save reveals a predefined newer sample version. Review latest details to compare it with your kept draft. No draft is written.
    </p>}
    {route === "/property-lists" && scenario === "conflict" && <p role="status" className="border-b border-border bg-card px-4 py-2 text-center text-xs leading-relaxed text-muted-foreground">
      Research conflict rehearsal: edit a saved property's notes or status, then save. The first refused save reveals a predefined newer sample version. Review it explicitly while keeping your draft. This scenario remains read-only.
    </p>}
    {writeBlocked && <div role="alert" className="flex items-center justify-center gap-3 border-b border-border bg-card px-4 py-2 text-xs">
      <span>{interactive ? "This write is disabled in interactive samples. Only stages, next actions, needs, client information, property lists, showings, saved tours, personal calendar items, color labels, import and duplicate merge can save." : "Design preview is read-only. No records were changed."}</span>
      <button type="button" className="font-semibold underline underline-offset-4" onClick={() => setWriteBlocked(false)}>Dismiss</button>
    </div>}
  </>;
}
function Preview() {
  const [reviewRole, setReviewRole] = React.useState(initialReviewRole);
  const pilot = closingReviewPilot();
  const role = pilot ? { agent: "Agent", broker: "Broker", admin: "Admin" }[reviewRole] : "Admin";
  const name = pilot === BUYER_DOCUMENTS_PILOT && reviewRole === "agent" ? "Mock Agent" : pilot ? `Sample ${role}` : "Sample Agent";
  const user = { name, email: null, imageUrl: null, role };
  const profile = { editable: true, display: { displayName: name, roleLabel: role, licenseLabel: null, imageUrl: null, completion: 100 } };
  function changeReviewRole(nextRole) {
    setPreviewReviewRole(nextRole);
    setReviewRole(nextRole);
  }
  return <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} storageKey="fortmark.design-preview.theme"><TooltipProvider delayDuration={250}><PreviewNavigation>
    <PreviewControls reviewRole={reviewRole} onReviewRoleChange={changeReviewRole} />
    <AppShell key={role} user={user} profile={profile} creationCapabilities={{ contacts: true, transactions: true, personalCalendar: true, sampleListing: false, sampleDocument: false }}>
      <Content roleLabel={role} />
    </AppShell>
  </PreviewNavigation></TooltipProvider></ThemeProvider>;
}
createRoot(document.getElementById("root")).render(<Preview />);
