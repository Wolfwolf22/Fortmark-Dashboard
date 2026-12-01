import { readChecklistTemplate, writeChecklistTemplate } from "@/lib/transactions/checklist-template-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return readChecklistTemplate("buyer", request);
}

export async function POST(request: Request) {
  return writeChecklistTemplate("buyer", request);
}
