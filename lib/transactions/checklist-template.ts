import { z } from "zod";
import { ACTIVE_STAGES, type ActiveStage } from "./stages.ts";

export type ChecklistTemplateSide = "listing" | "buyer";

export const MAX_CHECKLIST_TEMPLATE_ITEMS = 24;
export const MAX_CHECKLIST_TEMPLATE_LABEL = 160;
export const MAX_CHECKLIST_TEMPLATE_HELP = 400;

const checklistTemplateItemSchema = z.object({
  templateKey: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,63}$/),
  label: z.string().trim().min(1).max(MAX_CHECKLIST_TEMPLATE_LABEL).refine(value => !/[\u0000-\u001f\u007f]/u.test(value)),
  helpText: z.string().trim().max(MAX_CHECKLIST_TEMPLATE_HELP).refine(value => !/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value.replace(/\r\n/g, "\n"))).transform(value => value.replace(/\r\n/g, "\n")),
  stage: z.enum(ACTIVE_STAGES),
  required: z.boolean(),
  attachmentRequired: z.boolean(),
}).strict();

export const publishChecklistTemplateSchema = z.object({
  requestId: z.string().uuid(),
  expectedVersion: z.number().int().min(1).max(2_147_483_646).nullable(),
  requiresBrokerReview: z.boolean(),
  items: z.array(checklistTemplateItemSchema).min(ACTIVE_STAGES.length).max(MAX_CHECKLIST_TEMPLATE_ITEMS),
}).strict().superRefine(({ items }, ctx) => {
  if (new Set(items.map(item => item.templateKey)).size !== items.length) {
    ctx.addIssue({ code: "custom", path: ["items"], message: "Each checklist item needs a unique key." });
  }
  if (ACTIVE_STAGES.some(stage => !items.some(item => item.stage === stage))) {
    ctx.addIssue({ code: "custom", path: ["items"], message: "Add at least one item to each stage." });
  }
});

export type ChecklistTemplateItem = z.infer<typeof checklistTemplateItemSchema>;
export type PublishChecklistTemplateInput = z.infer<typeof publishChecklistTemplateSchema>;
export type ChecklistTemplate = {
  version: number | null;
  publishedAt: string | null;
  requiresBrokerReview: boolean;
  items: ChecklistTemplateItem[];
};

export function checklistStarterItem(templateKey: string, stage: ActiveStage, label: string, helpText: string): ChecklistTemplateItem {
  return { templateKey, stage, label, helpText, required: true, attachmentRequired: false };
}
