"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowUpRight, Building2, CalendarDays, Check, ClipboardList, History, MoreHorizontal, Plus, RefreshCw, Users, Workflow, Settings2 } from "lucide-react";
import { useSessionUser } from "@/components/layout/session-user";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { IconWell } from "@/components/ui/icon-well";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { getTransactionWorkspace } from "@/lib/data/adapters/transaction-workspace";
import { useQuery } from "@/lib/data/hooks";
import { TRANSACTION_STAGE_LABELS, type TransactionStage } from "@/lib/data/types";
import type { TransactionDeadlineView, TransactionWorkspace } from "@/lib/transactions/workspace-domain";
import { formatTransactionDay, transactionDeadlineState, calendarDayKey } from "@/lib/transactions/calendar-days";
import { cn, formatCurrency } from "@/lib/utils";
import type { TransactionChecklistItem } from "@/lib/transactions/checklist-domain";
import { isClosingReviewSide } from "@/lib/transactions/closing-review-domain";
import { TransactionSectionLayout, type TransactionSections } from "./section-layout";
import { checklistItemAnchor, deadlineAnchor } from "./broker-attention-navigation";
import { GcTransactionWorkspace } from "./gc-workspace";
import { TransactionPropertyHero } from "./transaction-property";
import { TransactionToursCard } from "./transaction-tours";
import { TransactionWorkflowTools,TransactionCommissionEstimate,CloseTransactionButton } from "./workflow-tools";
import { isListingSide } from "@/lib/transactions/workflow-domain";
import { TransactionVendorsCard } from "./transaction-vendors";
import { TransactionSetupDialog } from "./transaction-setup";
import { TransactionChecklistFiles } from "./checklist-files";
import { TransactionChecklistCard, TransactionChecklistReview } from "./transaction-checklist";
import { TransactionDetailsEditor } from "./details-editor";
import { TransactionDeadlineEditor, type DeadlineAction } from "./deadline-editor";
import { ClosingReviewCard } from "./closing-review";
import type { ChecklistDocumentTarget } from "./document-center";
import { TransactionStageControl } from "./stage-control";
import { TransactionProgress } from "./transaction-progress";
import { SIDE_LABELS } from "./txn-shared";
import { dueDescription, nextDeadline, transactionFailure, transactionHistoryLabel, TRANSACTION_TYPES, currentWorkspaceResponse, workspaceHistoryRecovery } from "./workspace-state";
function Heading({icon,children,action}:{icon:typeof Building2;children:ReactNode;action?:ReactNode}){return <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2.5"><IconWell icon={icon}/><h3 className="text-base font-semibold tracking-tight">{children}</h3></div>{action}</div>;}
function Fact({label,children}:{label:string;children:ReactNode}){return <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1.5 break-words text-sm font-semibold tabular">{children}</dd></div>;}
function Money({value}:{value:number|null}){return <>{value===null?"Not recorded":formatCurrency(value/100)}</>;}
type FileContentProps={workspace:TransactionWorkspace;canEdit:boolean;onEdit:(mode?:"details"|"notes")=>void;onDeadline:(action:DeadlineAction,deadline?:TransactionDeadlineView)=>void;now?:Date};
export function transactionFileSections({workspace,canEdit,onEdit,onDeadline,now=new Date()}:FileContentProps):TransactionSections{
 const {details,transaction,deadlines,parties}=workspace,next=nextDeadline(workspace),done=deadlines.filter(row=>row.completedAt).length;
 const ordered=[...deadlines].sort((a,b)=>Number(Boolean(a.completedAt))-Number(Boolean(b.completedAt))||a.dueDate.localeCompare(b.dueDate));
 return {
  'deadlines': <Card id="transaction-deadlines" tabIndex={-1} className="min-w-0 scroll-mt-28 p-4 sm:p-5"><Heading icon={CalendarDays} action={canEdit?<Button type="button" variant="outline" size="sm" onClick={()=>onDeadline("add")}><Plus aria-hidden/>Add deadline</Button>:undefined}>Deadlines</Heading><div className="mb-4 flex flex-wrap items-start justify-between gap-3 rounded-panel border border-border bg-tint p-4"><div className="min-w-0"><p className="text-xs text-muted-foreground">Next outstanding</p><p className="mt-1 break-words font-semibold">{next?.label??(deadlines.length?"All deadlines complete":"No deadline entered")}</p>{next&&<p className="mt-1 text-xs text-muted-foreground tabular">{formatTransactionDay(next.dueDate)} · {dueDescription(next.dueDate,now)}</p>}</div><p className="text-xs text-muted-foreground tabular">{done} of {deadlines.length} complete</p></div>{ordered.length?<ul className="divide-y divide-border">{ordered.map(row=>{const state=transactionDeadlineState(row.dueDate,row.completedAt,now);return <li key={row.id} id={deadlineAnchor(row.id)} tabIndex={-1} className="flex min-w-0 scroll-mt-28 items-start gap-3 rounded-panel py-4 first:pt-0 last:pb-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span aria-hidden className={cn("mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border",state==="done"?"border-primary bg-primary text-primary-foreground":"border-input bg-card")}>{state==="done"&&<Check className="h-3.5 w-3.5"/>}</span><div className="min-w-0 flex-1"><p className="break-words text-sm font-semibold">{row.label}</p><p className="mt-1 text-xs text-muted-foreground tabular">{formatTransactionDay(row.dueDate)} · {state==="done"?"Complete":dueDescription(row.dueDate,now)}</p>{row.note&&<p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">{row.note}</p>}</div>{canEdit&&<DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={`Actions for ${row.label}`}><MoreHorizontal aria-hidden/></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onSelect={()=>onDeadline(row.completedAt?"reopen":"complete",row)}>{row.completedAt?"Reopen deadline":"Mark complete"}</DropdownMenuItem><DropdownMenuItem onSelect={()=>onDeadline("edit",row)}>Edit deadline</DropdownMenuItem><DropdownMenuItem onSelect={()=>onDeadline("remove",row)}>Remove deadline</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}</li>;})}</ul>:<p className="text-sm leading-relaxed text-muted-foreground">Add the agreed dates for this file. Deadlines are entered manually.</p>}</Card>,
  'property-contract': <Card className="min-w-0 p-4 sm:p-5"><Heading icon={Building2} action={canEdit?<Button type="button" size="sm" variant="outline" onClick={()=>onEdit("details")}>Edit details</Button>:undefined}>Property & contract</Heading><dl className="grid min-w-0 grid-cols-1 gap-x-5 gap-y-5 sm:grid-cols-2"><Fact label="Property">{details.addressLine1}{details.addressLine2&&<><br/>{details.addressLine2}</>}<br/>{details.city}, {details.state} {details.postalCode}</Fact><Fact label="Type / representation">{TRANSACTION_TYPES[details.transactionType]}<br/><span className="font-normal text-muted-foreground">{SIDE_LABELS[transaction.side]}</span></Fact><Fact label="Contract price"><Money value={details.contractPriceCents}/></Fact><Fact label="Entered list price"><Money value={details.listPriceCents}/></Fact><Fact label="Contract executed">{formatTransactionDay(details.contractExecutionDate)}</Fact><Fact label="Scheduled closing">{formatTransactionDay(details.closingDate)}</Fact>{transaction.stage==="closed"&&transaction.closeDate&&<Fact label="Actual closing">{formatTransactionDay(transaction.closeDate)}</Fact>}<Fact label="MLS number">{details.mlsNumber??"Not recorded"}</Fact></dl>{details.listingKey&&<Button asChild variant="ghost" size="sm" className="mt-4 -ml-2"><Link href={`/listings/${encodeURIComponent(details.listingKey)}`}>View linked listing<ArrowUpRight aria-hidden/></Link></Button>}</Card>,
  'file-notes': <Card className="min-w-0 p-4 sm:p-5"><Heading icon={ClipboardList} action={canEdit?<Button type="button" size="sm" variant="ghost" onClick={()=>onEdit("notes")}>Edit notes</Button>:undefined}>Private file notes</Heading><p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{details.notes||"No private notes recorded."}</p></Card>,
  'workflow-position': <Card className="p-4 sm:p-5"><Heading icon={Workflow}>Workflow position</Heading><TransactionProgress stage={transaction.stage}/></Card>,
  'people': <Card className="min-w-0 p-4 sm:p-5"><Heading icon={Users}>People</Heading><p className="mb-4 text-xs text-muted-foreground">Responsible agent <span className="ml-1 font-semibold text-foreground">{transaction.agentName??"Not recorded"}</span></p>{parties.length?<ul className="divide-y divide-border">{parties.map(party=><li key={party.id} className="min-w-0 py-3 first:pt-0 last:pb-0"><div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><p className="break-words text-sm font-semibold">{party.displayName}</p><p className="mt-1 text-xs capitalize text-muted-foreground">{party.role.replaceAll("_"," ")}{party.isPrimary?" · Primary client":""}</p></div>{party.contactId&&party.canOpenContact&&<Button asChild size="sm" variant="ghost"><Link href={`/contacts?${new URLSearchParams({open:party.contactId})}`}>Contact<ArrowUpRight aria-hidden/></Link></Button>}</div>{party.company&&<p className="mt-2 break-words text-xs text-muted-foreground">{party.company}</p>}{party.email&&<p className="mt-1 break-all text-xs text-muted-foreground">{party.email}</p>}{party.phone&&<p className="mt-1 break-words text-xs text-muted-foreground">{party.phone}</p>}</li>)}</ul>:<p className="text-sm text-muted-foreground">No parties recorded.</p>}</Card>,
  'commission-terms': <Card className="min-w-0 p-4 sm:p-5"><Heading icon={ClipboardList}>Entered commission terms</Heading><dl className="grid min-w-0 grid-cols-2 gap-5"><Fact label="Rate">{details.commissionRateBps===null?"Not recorded":`${details.commissionRateBps/100}%`}</Fact><Fact label="Flat commission"><Money value={details.commissionFlatCents}/></Fact><Fact label="Agent split">{details.agentSplitBps===null?"Not recorded":`${details.agentSplitBps/100}%`}</Fact><Fact label="Transaction fee"><Money value={details.transactionFeeCents}/></Fact><Fact label="Referral fee">{details.referralFeeBps===null?"Not recorded":`${details.referralFeeBps/100}%`}</Fact></dl><p className="mt-4 border-t border-border pt-3 text-xs leading-relaxed text-muted-foreground">These are recorded terms, not a closing statement or payment confirmation.</p></Card>
 };
}
export function TransactionFileContent(props:FileContentProps){
 const cards=transactionFileSections(props);
 return <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]"><div className="min-w-0 space-y-5">{cards.deadlines}{cards["property-contract"]}{cards["file-notes"]}</div><div className="min-w-0 space-y-5">{cards["workflow-position"]}{cards.people}{cards["commission-terms"]}</div></div>;
}
const FIELD_LABELS:Record<string,string>={tourId:"Showing tour",listingPlan:"Listing term",privateNotes:"Private notes",parties:"Party links",openHouses:"Open houses",reopenRequest:"Reopen request",closingReview:"Broker closing review",helpText:"Checklist guidance",deletedAt:"Recoverable deletion",deletedReason:"Deletion reason",closedDate:"Actual close date",terminalReason:"Exit reason",addressLine1:"Address",addressLine2:"Unit",city:"City",state:"State",postalCode:"Postal code",transactionType:"Transaction type",contractPriceCents:"Contract price",listPriceCents:"List price",commissionRateBps:"Commission rate",commissionFlatCents:"Flat commission",agentSplitBps:"Agent split",transactionFeeCents:"Transaction fee",referralFeeBps:"Referral fee",contractExecutionDate:"Contract date",closingDate:"Closing date",notes:"Private notes",listingDataset:"MLS source",listingLinkedAt:"MLS link",listingKey:"Listing link",mlsNumber:"MLS number",vendorDetails:"Vendor record details",vendorAttachments:"Vendor documents",attachments:"Checklist files",attachmentRequired:"File requirement",vendorId:"Vendor selection",vendorStatus:"Vendor status",checklistItemId:"Checklist item",templateKey:"Checklist item",kind:"Deadline type",label:"Deadline label",dueDate:"Due date",note:"Private note",completedAt:"Completion",removedAt:"Removal",stage:"Stage",side:"Representation"};
export function TransactionHistory({workspace}:{workspace:TransactionWorkspace}){return <ul className="divide-y divide-border">{workspace.history.items.map(event=><li key={event.id} className="py-3 first:pt-0 last:pb-0"><p className="text-sm font-semibold">{event.fromStage&&event.toStage?`Stage changed · ${TRANSACTION_STAGE_LABELS[event.fromStage as TransactionStage]??"Previous stage"} → ${TRANSACTION_STAGE_LABELS[event.toStage as TransactionStage]??"Current stage"}`:transactionHistoryLabel(event)}</p>{event.action!=="create"&&event.eventType!=="transaction_created"&&event.fields.some(field=>FIELD_LABELS[field])&&<p className="mt-1 text-xs text-muted-foreground">{event.fields.map(field=>FIELD_LABELS[field]).filter(Boolean).join(", ")}</p>}<p className="mt-1 text-xs text-muted-foreground tabular">{new Date(event.createdAt).toLocaleString("en-US",{timeZone:"America/New_York",month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit"})} ET</p></li>)}</ul>;}
export function TransactionFileHeader({workspace,canEdit,loading,onRefresh,onSetup}:{workspace:TransactionWorkspace;canEdit:boolean;loading:boolean;onRefresh:()=>void;onSetup?:()=>void}){return <header className="flex min-w-0 flex-col items-start justify-between gap-4 border-b border-border pb-5 md:flex-row"><div className="flex w-full min-w-0 items-start gap-3 md:w-auto md:flex-1"><IconWell icon={Building2} className="h-10 w-10 shrink-0 rounded-panel"/><div className="min-w-0"><p className="text-micro">Transaction file</p><h2 id="transaction-file-heading" tabIndex={-1} className="mt-1 break-words text-[26px] font-semibold leading-tight tracking-[-0.035em] sm:text-[30px]">{workspace.transaction.address}</h2><p className="mt-2 break-words text-sm text-muted-foreground">{workspace.transaction.city} · {workspace.transaction.clientName}</p></div></div><div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{!workspace.closingReview?.required && <CloseTransactionButton workspace={{...workspace,canEdit}} onRefresh={onRefresh}/>}<TransactionStageControl transaction={workspace.transaction} brokerCloses={workspace.closingReview?.required} canEdit={canEdit} onRefresh={onRefresh}/><Button type="button" size="icon" variant="outline" className="h-11 w-11" aria-label="Refresh transaction file" disabled={loading} onClick={onRefresh}><RefreshCw aria-hidden/></Button>{workspace.canManageTransactionSetup&&onSetup&&<Button type="button" variant="outline" className="h-11 w-11 shrink-0 px-0 sm:w-auto sm:px-3" aria-label="Transaction setup" onClick={onSetup}><Settings2 aria-hidden/><span className="hidden sm:inline">Transaction setup</span></Button>}</div></header>;}
export function TransactionWorkspaceView({id}:{id:string}){
 const session=useSessionUser(),roleCanWrite=session.role!=="Member",params=useSearchParams(),from=params.get("from"),back=from?.startsWith("/transactions?")?from:"/transactions";
 const backWorklist = new URLSearchParams(back.split("?")[1]).get("worklist");
 const backLabel = backWorklist === "broker-attention" ? "Broker attention" : backWorklist === "broker-review" ? "Broker review queue" : "Transactions";
 const [historyPage,setHistoryPage]=useState(1),[historyExpanded,setHistoryExpanded]=useState(false),[accepted,setAccepted]=useState<TransactionWorkspace|null>(null),[editing,setEditing]=useState<"details"|"notes"|null>(null),[deadline,setDeadline]=useState<{action:DeadlineAction;row?:TransactionDeadlineView}|null>(null),[checklistReview,setChecklistReview]=useState<{item:TransactionChecklistItem;action:"complete"|"reopen"}|null>(null),[helpItem,setHelpItem]=useState<TransactionChecklistItem|null>(null),[fileItemId,setFileItemId]=useState<string|null>(null),[filesOpen,setFilesOpen]=useState(false),[filesPending,setFilesPending]=useState(false),[setupOpen,setSetupOpen]=useState(false);
 const query=useQuery(async()=>({id,requestPage:historyPage,result:await getTransactionWorkspace(id,{historyPage,includeDeleted:true})}),[id,historyPage]);
 const queried=currentWorkspaceResponse(id,historyPage,query.data);
 useEffect(()=>{const recovered=workspaceHistoryRecovery(id,historyPage,query.data,!query.loading&&!query.error);if(recovered!==null)setHistoryPage(recovered);},[id,historyPage,query.data,query.loading,query.error]);
 const candidate=accepted?.transaction.id===id&&accepted.history.page===historyPage&&(!queried||Date.parse(accepted.updatedAt)>Date.parse(queried.updatedAt))?accepted:queried;
 const status=(query.error as (Error & {status?:number}) | null)?.status,workspace=[401,403,404].includes(status??0)?undefined:candidate;
 const workspaceId = workspace?.transaction.id;
 useEffect(() => {
  if (!workspaceId) return;
  function focusTransactionAnchor() {
    const anchor = window.location.hash.slice(1);
    const checklistItem = anchor.startsWith(checklistItemAnchor(""));
    const deadline = anchor.startsWith(deadlineAnchor(""));
    const section = checklistItem ? "transaction-checklist" : deadline ? "transaction-deadlines" : anchor;
    if (!["closing-review", "reopen-review", "document-center", "transaction-checklist", "transaction-deadlines"].includes(section)) return;
    const target = document.getElementById(anchor) ?? document.getElementById(section);
    const details = checklistItem ? target?.closest("details") : undefined;
    if (details) details.open = true;
    target?.scrollIntoView({ block: "start" });
    target?.focus({ preventScroll: true });
  }
  focusTransactionAnchor();
  window.addEventListener("hashchange", focusTransactionAnchor);
  return () => window.removeEventListener("hashchange", focusTransactionAnchor);
 }, [workspaceId]);
 const [checklistTarget, setChecklistTarget] = useState<ChecklistDocumentTarget | null>(null);
 const checklistDocumentsEnabled = workspace ? isClosingReviewSide(workspace.transaction.side) : false;
 function openChecklistDocuments(item: Pick<TransactionChecklistItem, "id" | "label">, attachmentId?: string) {
  setChecklistTarget({itemId:item.id, itemLabel:item.label, attachmentId});
  const center = document.getElementById("document-center");
  center?.scrollIntoView({block:"start"});
  if (!attachmentId) center?.focus({preventScroll:true});
 }
 const [now,setNow]=useState(()=>new Date());
 useEffect(()=>{function refresh(){setNow(new Date());query.refetch();}function visible(){if(document.visibilityState==="visible")refresh();}window.addEventListener("focus",refresh);document.addEventListener("visibilitychange",visible);const timer=window.setInterval(()=>{const next=new Date();setNow(previous=>calendarDayKey(previous)!==calendarDayKey(next)?next:previous);},60000);return()=>{window.removeEventListener("focus",refresh);document.removeEventListener("visibilitychange",visible);window.clearInterval(timer);};},[query.refetch]);
 async function reload(){const fresh=await getTransactionWorkspace(id,{historyPage,includeDeleted:true});setAccepted(fresh);query.refetch();return fresh;}
 const canEdit=Boolean(roleCanWrite&&workspace?.canEdit&&!query.error);
 if(workspace?.transaction.side==="gc")return <GcTransactionWorkspace workspace={workspace} back={back} loading={query.loading} onRefresh={query.refetch} error={query.error}/>;
 return <div className="min-w-0 space-y-5">
  <Button asChild variant="ghost" size="sm" className="-ml-2"><Link href={back}><ArrowLeft aria-hidden/>{backLabel}</Link></Button>
  {query.error&&<div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-border bg-tint p-4"><p className="max-w-2xl text-sm leading-relaxed">{transactionFailure(query.error)}</p><Button type="button" size="sm" variant="outline" disabled={query.loading} onClick={query.refetch}>Retry</Button></div>}
  {!workspace&&query.loading&&<div className="space-y-4"><Skeleton className="h-20 w-full"/><Skeleton className="h-80 w-full rounded-card"/></div>}
  {workspace&&<><TransactionFileHeader workspace={workspace} canEdit={canEdit} loading={query.loading} onRefresh={query.refetch} onSetup={session.role==="Admin"?()=>setSetupOpen(true):undefined}/>{!canEdit&&<p className="text-xs leading-relaxed text-muted-foreground">{workspace.workflow?.deletedAt?"This deleted file is retained and read-only until restored.":roleCanWrite?"This file is in a final stage and is read-only. Its recorded details and history remain available.":"You have read-only access to this transaction file."}</p>}</>}
  {workspace && checklistDocumentsEnabled && <ClosingReviewCard key={workspace.transaction.id} workspace={workspace} actionsDisabled={Boolean(query.error)} checklistTarget={checklistTarget} onChecklistTarget={setChecklistTarget} onSaved={value=>{if(value.history.page===historyPage)setAccepted(value);}} onRefresh={query.refetch}/>}
  <TransactionWorkflowTools id={id} workspace={workspace} canEdit={canEdit} onSaved={setAccepted} onReload={reload} helpItem={helpItem} onHelpConsumed={()=>setHelpItem(null)} renderSections={workflowSections=>workspace?<TransactionSectionLayout sections={{
    ...workflowSections,
    "mls-property":<TransactionPropertyHero workspace={workspace} canEdit={canEdit} onSaved={setAccepted} onReload={reload}/>,
    "showing-tours":!isListingSide(workspace.transaction.side)?<TransactionToursCard workspace={workspace} canEdit={canEdit} onSaved={setAccepted} onReload={reload}/>:undefined,
    "stage-checklist":<TransactionChecklistCard workspace={workspace} canEdit={canEdit} onReview={(item,action)=>setChecklistReview({item,action})} onHelp={item=>setHelpItem(item)} onFiles={item=>{if(!filesPending)setFileItemId(item.id);setFilesOpen(true);}} onDocuments={checklistDocumentsEnabled?openChecklistDocuments:undefined}/>,
    "commission-estimate":<TransactionCommissionEstimate workspace={workspace}/>,
    ...transactionFileSections({workspace,canEdit,onEdit:mode=>setEditing(mode??"details"),onDeadline:(action,row)=>setDeadline({action,row}),now}),
    vendors:<TransactionVendorsCard workspace={workspace} canEdit={canEdit} onSaved={setAccepted} onReload={reload}/>,
    "file-history":<Card className="min-w-0 p-4 sm:p-5"><Heading icon={History} action={<Button type="button" variant="ghost" size="sm" onClick={()=>setHistoryExpanded(value=>!value)}>{historyExpanded?"Collapse history":"Show all history"}</Button>}>File history <span className="text-xs font-normal text-muted-foreground">({workspace.history.total})</span></Heading>
    {!historyExpanded?<p className="text-xs text-muted-foreground">Recorded changes are retained. Open the full history when you need to review them.</p>:<>{workspace.history.items.length?<TransactionHistory workspace={workspace}/>:<p className="text-sm text-muted-foreground">No file history recorded yet.</p>}{workspace.history.total>workspace.history.pageSize&&<div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4"><p className="text-xs text-muted-foreground tabular">Page {workspace.history.page} of {Math.max(1,Math.ceil(workspace.history.total/workspace.history.pageSize))}</p><div className="flex gap-2"><Button type="button" variant="outline" size="sm" disabled={query.loading||historyPage<=1} onClick={()=>setHistoryPage(page=>page-1)}>Previous history</Button><Button type="button" variant="outline" size="sm" disabled={query.loading||historyPage*workspace.history.pageSize>=workspace.history.total} onClick={()=>setHistoryPage(page=>page+1)}>Next history</Button></div></div>}</>}
   </Card>
  }}/>:null}/>
  {workspace&&<>
   <TransactionSetupDialog open={setupOpen} canManage={session.role==="Admin"&&workspace.canManageTransactionSetup} onClose={()=>setSetupOpen(false)}/>
   {fileItemId&&<TransactionChecklistFiles key={fileItemId} workspace={workspace} itemId={fileItemId} open={filesOpen} onClose={()=>setFilesOpen(false)} onSaved={setAccepted} onReload={reload} onPendingChange={setFilesPending} onViewDocument={checklistDocumentsEnabled?attachment=>{const item=workspace.checklist.items.find(row=>row.id===fileItemId);if(!item)return;setFilesOpen(false);openChecklistDocuments(item,attachment.id);}:undefined}/>}
   {checklistReview&&<TransactionChecklistReview workspace={workspace} item={checklistReview.item} action={checklistReview.action} onClose={()=>setChecklistReview(null)} onSaved={setAccepted} onReload={reload}/>}
   {editing&&<TransactionDetailsEditor mode={editing} workspace={workspace} onClose={()=>setEditing(null)} onSaved={setAccepted} onReload={reload}/>}
   {deadline&&<TransactionDeadlineEditor workspace={workspace} action={deadline.action} deadline={deadline.row} onClose={()=>setDeadline(null)} onSaved={setAccepted} onReload={reload}/>}
  </>}
 </div>;
}
