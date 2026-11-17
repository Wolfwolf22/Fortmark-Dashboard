export const BROKER_REVIEW_PATH = "/transactions?worklist=broker-review";
export const BROKER_ATTENTION_PILOT = { key: "broker-attention", label: "Broker attention", path: "/transactions?worklist=broker-attention" };
export const SAMPLE_BROKER_ID = "30000000-0000-4000-8000-000000000003";
export const SAMPLE_REVIEW_ADMIN_ID = "30000000-0000-4000-8000-000000000004";
export const MOCK_AGENT_ID = "30000000-0000-4000-8000-000000000005";
export const BUYER_DOCUMENTS_PILOT = {
  key: "buyer-documents",
  side: "buyer",
  label: "Buyer Document Center",
  path: "/documents?transaction=sample-buyer-documents",
  id: "88000000-0000-4000-8000-000000000103",
};

export const closingReviewPilots = [
  { key: "listing-review", side: "listing", label: "Listing", path: "/transactions/sample-listing-review", id: "88000000-0000-4000-8000-000000000101" },
  { key: "buyer-review", side: "buyer", label: "Buyer", path: "/transactions/sample-buyer-review", id: "88000000-0000-4000-8000-000000000102" },
  BUYER_DOCUMENTS_PILOT,
  { key: "buyer-checklist-files", side: "buyer", label: "Buyer checklist files", path: "/transactions/sample-buyer-checklist-files", id: "88000000-0000-4000-8000-000000000104", checklistDocuments: true },
  { key: "listing-checklist-files", side: "listing", label: "Listing checklist files", path: "/transactions/sample-listing-checklist-files", id: "88000000-0000-4000-8000-000000000105", checklistDocuments: true },
];

export function closingReviewPilot(params = new URLSearchParams(globalThis.window?.location?.search)) {
  if (params.get("scenario") !== "interactive") return undefined;
  const key = params.get("pilot");
  if (key === BROKER_ATTENTION_PILOT.key) return BROKER_ATTENTION_PILOT;
  return closingReviewPilots.find(pilot => pilot.key === key);
}

export function startsAtBrokerReview(params = new URLSearchParams(globalThis.window?.location?.search)) {
  return Boolean(closingReviewPilot(params)) && params.get("start") === "broker";
}

export const SAMPLE_REVIEW_FILENAME = "sample-closing-statement.pdf";

/** One page of synthetic attachment evidence for the return-and-resubmit exercise. */
export function sampleListingReviewEvidence() {
  const content = "BT /F1 20 Tf 60 710 Td (Sample closing statement) Tj /F1 12 Tf 0 -28 Td (FortMark interactive preview. Fictional evidence for upload testing.) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const start = pdf.length;
  return pdf + `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
}
