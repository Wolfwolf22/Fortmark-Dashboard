import { parseTransactionFilters } from "../../lib/transactions/filters.ts";
import { readTransactionWorkspaceQuery } from "../../lib/transactions/workspace-domain.ts";
import { listPreviewTransactions, getPreviewTransaction, getPreviewTransactionWorkspace, createPreviewTransaction, changePreviewTransactionStage, updatePreviewTransactionWorkspace, mutatePreviewTransactionDeadline, mutatePreviewTransactionChecklist, mutatePreviewTransactionWorkflow, readPreviewBrokerReviewQueue, mutatePreviewClosingReview } from "./transaction-model.mjs";
import { transactionOperationsTransport } from "./transaction-operations-transport.mjs";
import { vendorDetailTransport } from "./vendor-detail-transport.mjs";
import { transactionPropertyTransport } from "./transaction-property-transport.mjs";
import { transactionTourTransport } from "./transaction-tour-transport.mjs";
import { readPreviewChecklistTemplate, publishPreviewChecklistTemplate } from "./checklist-template.mjs";
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json","Cache-Control":"private, no-store" } });
export async function transactionTransport(path, url, input, init = {}) {
  const tours=await transactionTourTransport(path,url,input,init);if(tours)return tours;
  const property=await transactionPropertyTransport(path,url,input,init);if(property)return property;
  const detail=await vendorDetailTransport(path,url,input,init);if(detail)return detail;
  const operation=await transactionOperationsTransport(path,url,input,init);if(operation)return operation;
  if (path !== "/api/transactions" && !path.startsWith("/api/transactions/")) return undefined;
  const method = (init.method || (typeof input === "object" && input.method) || "GET").toUpperCase();
  try {
    if (path === "/api/transactions/source" && method === "GET") return json({ source: "db" });
    const route = /^\/api\/transactions\/([^/]+)(?:\/(workspace|deadlines|checklist|stage|workflow|closing-review))?$/.exec(path);
    const checklistSide = /^\/api\/transactions\/setup\/(listing|buyer)-checklist$/.exec(path)?.[1];
    const brokerQueue = path === "/api/transactions/broker-review";
    if ((checklistSide || brokerQueue || route?.[2] === "closing-review") && url.search) return json({ error: checklistSide ? `invalid_${checklistSide}_checklist` : "invalid_closing_review" }, 400);
    if (method === "GET") {
      if (checklistSide) return json(readPreviewChecklistTemplate(checklistSide));
      if (brokerQueue) return json(readPreviewBrokerReviewQueue());
      if (path === "/api/transactions") { const { filters, range } = parseTransactionFilters(key => key === "q" ? null : url.searchParams.get(key)); return json({ items: listPreviewTransactions(filters, range) }); }
      if (!route) return json({ error: "not_found" }, 404);
      const id = decodeURIComponent(route[1]);
      if (route[2] === "workspace") { const query = readTransactionWorkspaceQuery(url.searchParams); if (!query) return json({ error: "invalid_transaction" }, 400); return json(getPreviewTransactionWorkspace(id, query)); }
      if (!route[2]) return json({ transaction: getPreviewTransaction(id) });
      return json({ error: "not_found" }, 404);
    }
    const raw = init.body === undefined && input instanceof Request ? await input.text() : init.body;
    if (typeof raw !== "string" || new TextEncoder().encode(raw).length > 65536) return json({ error: "invalid_transaction" }, 400);
    let body; try { body = JSON.parse(raw); } catch { return json({ error: "invalid_transaction" }, 400); }
    if (checklistSide && method === "POST") return json(publishPreviewChecklistTemplate(checklistSide, body));
    if (path === "/api/transactions/search" && method === "POST") { if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid_transaction" }, 400); const { filters, range } = parseTransactionFilters(key => typeof body[key] === "string" ? body[key] : null); return json({ items: listPreviewTransactions(filters, range) }); }
    if (path === "/api/transactions" && method === "POST") return json({ transaction: await createPreviewTransaction(body) }, 201);
    if (!route) return json({ error: "not_found" }, 404);
    const id = decodeURIComponent(route[1]);
    if(method==="POST"&&route[2]==="workflow"){if([...url.searchParams.keys()].length)return json({error:"invalid_workflow"},400);return json(await mutatePreviewTransactionWorkflow(id,body));}
    if (method === "PATCH" && route[2] === "workspace") return json(await updatePreviewTransactionWorkspace(id, body));
    if (method === "POST" && route[2] === "stage") return json({ transaction: await changePreviewTransactionStage(id, body) });
    if (method === "POST" && route[2] === "closing-review") return json(await mutatePreviewClosingReview(id, body));
    if (method === "POST" && route[2] === "deadlines") return json(await mutatePreviewTransactionDeadline(id, body));
    if (method === "POST" && route[2] === "checklist") return json(await mutatePreviewTransactionChecklist(id, body));
    return json({ error: "method_not_allowed" }, 405);
  } catch (error) { return json({ error: error.code || "preview_failure" }, error.status || 500); }
}
