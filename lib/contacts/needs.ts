/**
 * Client needs — what a person is trying to accomplish, as structured data.
 *
 * Not an opportunity (no forecast, no won/lost) and not a deal. One contact has
 * many needs, because the same person may buy one home and sell another. The
 * fields are FortMark's own vocabulary so a future search service can turn a
 * need into an MLS query without reading a paragraph — and so this table never
 * carries an MLS vendor's field names. Any translation belongs to that service.
 *
 * Everything here is pure and isomorphic: the form, the routes, the future AI
 * boundary and the tests share one definition of what a valid need is, what a
 * change to one is, and how one reads on a screen.
 */
import { z } from "zod";

export const NEED_KINDS = ["buy", "sell", "rent", "lease", "other"] as const;
export const NEED_STATUSES = ["active", "paused", "fulfilled", "archived"] as const;
export const NEED_FINANCING = ["cash", "conventional", "fha", "va", "other", "unknown"] as const;
export const NEED_PROPERTY_TYPES = ["singleFamily", "condo", "townhouse", "multiFamily", "land", "other"] as const;

export type NeedKind = (typeof NEED_KINDS)[number];
export type NeedStatus = (typeof NEED_STATUSES)[number];
export type NeedFinancing = (typeof NEED_FINANCING)[number];
export type NeedPropertyType = (typeof NEED_PROPERTY_TYPES)[number];

/**
 * `rent` is a person looking to rent a home; `lease` is a commercial or
 * longer-term lease. Landlord and tenant are roles a person plays in a
 * transaction, not what they are looking for, so they are not needs.
 */
export const NEED_KIND_LABELS: Record<NeedKind, string> = {
  buy: "Buying",
  sell: "Selling",
  rent: "Renting",
  lease: "Leasing",
  other: "Other",
};
export const NEED_STATUS_LABELS: Record<NeedStatus, string> = {
  active: "Active",
  paused: "Paused",
  fulfilled: "Fulfilled",
  archived: "Archived",
};
export const NEED_FINANCING_LABELS: Record<NeedFinancing, string> = {
  cash: "Cash",
  conventional: "Conventional",
  fha: "FHA",
  va: "VA",
  other: "Other",
  unknown: "Unknown",
};
export const NEED_PROPERTY_TYPE_LABELS: Record<NeedPropertyType, string> = {
  singleFamily: "Single family",
  condo: "Condo",
  townhouse: "Townhouse",
  multiFamily: "Multi-family",
  land: "Land",
  other: "Other",
};

/** Bounds, kept in step with the database checks (`contact_needs_*_check`). */
export const NEED_LIMITS = {
  propertyTypes: 8,
  areas: 12,
  mustHaves: 20,
  avoid: 20,
  itemLength: 80,
  timelineNote: 200,
  otherDescription: 200,
  additional: 2000,
  maxCents: 9_999_999_999_99,
  maxBeds: 30,
  maxBaths: 30,
  maxSqft: 1_000_000,
} as const;

const item = z.string().trim().min(1).max(NEED_LIMITS.itemLength);
/** A list of short strings: trimmed, de-duplicated ignoring case, bounded. */
const list = (max: number) =>
  z
    .array(item)
    .max(max)
    .transform((values) => {
      const seen = new Set<string>();
      return values.filter((v) => {
        const key = v.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    });
const cents = z.number().int().min(0).max(NEED_LIMITS.maxCents);
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "not a real date");
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v));
const otherDescription = optionalText(NEED_LIMITS.otherDescription)
  .refine(value => value === null || !value.includes("\u0000"), "invalid text");

const fields = {
  kindOther: otherDescription.nullable(),
  propertyTypes: z.array(z.enum(NEED_PROPERTY_TYPES)).max(NEED_LIMITS.propertyTypes).transform((v) => Array.from(new Set(v))),
  propertyTypeOther: otherDescription.nullable(),
  areas: list(NEED_LIMITS.areas),
  priceMinCents: cents.nullable(),
  priceMaxCents: cents.nullable(),
  minBeds: z.number().int().min(0).max(NEED_LIMITS.maxBeds).nullable(),
  minBaths: z
    .number()
    .min(0)
    .max(NEED_LIMITS.maxBaths)
    .refine((v) => Number.isInteger(v * 2), "whole or half baths")
    .nullable(),
  minSqft: z.number().int().min(0).max(NEED_LIMITS.maxSqft).nullable(),
  targetDate: day.nullable(),
  timelineNote: optionalText(NEED_LIMITS.timelineNote).nullable(),
  financing: z.enum(NEED_FINANCING).nullable(),
  financingOther: otherDescription.nullable(),
  mustHaves: list(NEED_LIMITS.mustHaves),
  avoid: list(NEED_LIMITS.avoid),
  additionalRequirements: optionalText(NEED_LIMITS.additional).nullable(),
};

const priceOrdered = (v: { priceMinCents?: number | null; priceMaxCents?: number | null }) =>
  v.priceMinCents == null || v.priceMaxCents == null || v.priceMaxCents >= v.priceMinCents;

type OtherSelections = {
  kind?: NeedKind;
  kindOther?: string | null;
  propertyTypes?: readonly NeedPropertyType[];
  propertyTypeOther?: string | null;
  financing?: NeedFinancing | null;
  financingOther?: string | null;
};

/** A hidden draft never becomes a saved requirement for an unselected Other. */
export function normalizeNeedOther<T extends OtherSelections>(value: T) {
  return {
    ...value,
    kindOther: value.kind === "other" ? value.kindOther?.trim() || null : null,
    propertyTypeOther: value.propertyTypes?.includes("other") ? value.propertyTypeOther?.trim() || null : null,
    financingOther: value.financing === "other" ? value.financingOther?.trim() || null : null,
  };
}

export function missingNeedOther(value: OtherSelections): ("kindOther" | "propertyTypeOther" | "financingOther")[] {
  const missing: ("kindOther" | "propertyTypeOther" | "financingOther")[] = [];
  if (value.kind === "other" && !value.kindOther?.trim()) missing.push("kindOther");
  if (value.propertyTypes?.includes("other") && !value.propertyTypeOther?.trim()) missing.push("propertyTypeOther");
  if (value.financing === "other" && !value.financingOther?.trim()) missing.push("financingOther");
  return missing;
}

/** Creating a need: a kind, and whatever else is known. Strict, so nothing unknown is half-honoured. */
export const createNeedSchema = z
  .object({ kind: z.enum(NEED_KINDS), ...fields, status: z.enum(NEED_STATUSES).optional() })
  .partial({ propertyTypes: true, areas: true, mustHaves: true, avoid: true })
  .partial({
    priceMinCents: true,
    priceMaxCents: true,
    minBeds: true,
    minBaths: true,
    minSqft: true,
    targetDate: true,
    timelineNote: true,
    financing: true,
    kindOther: true,
    propertyTypeOther: true,
    financingOther: true,
    additionalRequirements: true,
  })
  .strict()
  .refine(priceOrdered, { message: "maximum is below minimum", path: ["priceMaxCents"] })
  .superRefine((value, ctx) => {
    for (const field of missingNeedOther(value)) ctx.addIssue({ code: "custom", path: [field], message: "Describe the selected Other option." });
  })
  .transform(normalizeNeedOther);

/**
 * Changing a need: any field, or its status. `null` clears a scalar; an empty list clears a list.
 * `expectedUpdatedAt` is the need revision the form was opened from; the service
 * requires it, so a stale form cannot quietly put back another person's edit.
 */
export const updateNeedSchema = z
  .object({ kind: z.enum(NEED_KINDS), status: z.enum(NEED_STATUSES), ...fields, expectedUpdatedAt: z.string().datetime({ offset: true }) })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).some((key) => key !== "expectedUpdatedAt"), { message: "nothing to change" })
  .refine(priceOrdered, { message: "maximum is below minimum", path: ["priceMaxCents"] });

export type CreateNeedInput = z.infer<typeof createNeedSchema>;
export type UpdateNeedInput = z.infer<typeof updateNeedSchema>;

/** A need as the screen and the future AI service see it. Nothing here is an id of a person. */
export interface NeedView {
  id: string;
  kind: NeedKind;
  /** Optional on older DTOs; legacy Other records may have no description. */
  kindOther?: string | null;
  status: NeedStatus;
  propertyTypes: NeedPropertyType[];
  propertyTypeOther?: string | null;
  areas: string[];
  priceMinCents: number | null;
  priceMaxCents: number | null;
  minBeds: number | null;
  minBaths: number | null;
  minSqft: number | null;
  targetDate: string | null;
  timelineNote: string | null;
  financing: NeedFinancing | null;
  financingOther?: string | null;
  mustHaves: string[];
  avoid: string[];
  additionalRequirements: string | null;
  createdAt: string;
  updatedAt: string;
}

export const NEED_EDITABLE_FIELDS = [
  "kind",
  "kindOther",
  "propertyTypes",
  "propertyTypeOther",
  "areas",
  "priceMinCents",
  "priceMaxCents",
  "minBeds",
  "minBaths",
  "minSqft",
  "targetDate",
  "timelineNote",
  "financing",
  "financingOther",
  "mustHaves",
  "avoid",
  "additionalRequirements",
] as const;
export type NeedField = (typeof NEED_EDITABLE_FIELDS)[number] | "status";

export type NeedPlan =
  | { ok: true; set: Partial<Omit<NeedView, "id" | "createdAt" | "updatedAt">>; changed: NeedField[]; status?: { from: NeedStatus; to: NeedStatus } }
  | { ok: false; reason: "price" | "other" };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What an update would change, without a database. Only real changes are written
 * and audited, and what is audited is the NAMES of the fields — never the areas,
 * the money or the requirements. The price ordering is checked against what is
 * stored too, so raising the minimum past a stored maximum is refused.
 */
export function planNeedUpdate(current: NeedView, patch: UpdateNeedInput): NeedPlan {
  const set: Record<string, unknown> = {};
  const changed: NeedField[] = [];
  // Status transitions stay possible for pre-description legacy rows. Any
  // content save must describe all effective Other selections. Validate the
  // merged row so a partial patch cannot evade a selected Other's requirement.
  const contentSave = NEED_EDITABLE_FIELDS.some(field => patch[field] !== undefined);
  const supplied = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
  const effective = normalizeNeedOther({ ...current, ...supplied });
  if (contentSave && missingNeedOther(effective).length) return { ok: false, reason: "other" };
  for (const field of NEED_EDITABLE_FIELDS) {
    const customField = field === "kindOther" || field === "propertyTypeOther" || field === "financingOther";
    if (!(field in patch) && !customField) continue;
    const next = (effective as unknown as Record<string, unknown>)[field];
    if (next === undefined) continue;
    if (!same(next, customField ? current[field] ?? null : current[field])) {
      set[field] = next;
      changed.push(field);
    }
  }
  let status: { from: NeedStatus; to: NeedStatus } | undefined;
  if (patch.status !== undefined && patch.status !== current.status) {
    set.status = patch.status;
    changed.push("status");
    status = { from: current.status, to: patch.status };
  }
  const min = "priceMinCents" in set ? (set.priceMinCents as number | null) : current.priceMinCents;
  const max = "priceMaxCents" in set ? (set.priceMaxCents as number | null) : current.priceMaxCents;
  if (min != null && max != null && max < min) return { ok: false, reason: "price" };
  return { ok: true, set: set as Extract<NeedPlan, { ok: true }>["set"], changed, ...(status ? { status } : {}) };
}

// --- How a need reads ---------------------------------------------------------------

/** "$600K", "$1.2M", "$950". Whole dollars in, no invented precision. */
export function formatMoneyShort(cents: number): string {
  const dollars = cents / 100;
  if (dollars >= 1_000_000) return `$${trim(dollars / 1_000_000)}M`;
  if (dollars >= 1_000) return `$${trim(dollars / 1_000)}K`;
  return `$${Math.round(dollars)}`;
}
const trim = (n: number) => String(Math.round(n * 10) / 10).replace(/\.0$/, "");

export function formatPriceRange(min: number | null, max: number | null): string | null {
  if (min != null && max != null) return min === max ? formatMoneyShort(min) : `${formatMoneyShort(min)}–${formatMoneyShort(max)}`;
  if (min != null) return `${formatMoneyShort(min)}+`;
  if (max != null) return `Up to ${formatMoneyShort(max)}`;
  return null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function formatTarget(dayKey: string): string {
  const [y, m] = dayKey.split("-");
  return `${MONTHS[Number(m) - 1]} ${y}`;
}

/**
 * A compact summary from what is actually stored, and nothing else: a need with
 * no budget has no budget line, not "Budget: unknown". Ordered as a person reads
 * it — what, where, how much, how big, when.
 */
export function summarizeNeed(need: NeedView): { headline: string; lines: string[] } {
  const lines: string[] = [];
  if (need.areas.length) lines.push(need.areas.join(" · "));
  if (need.propertyTypes.length) lines.push(need.propertyTypes.map((t) => t === "other" && need.propertyTypeOther?.trim() ? `Other: ${need.propertyTypeOther}` : NEED_PROPERTY_TYPE_LABELS[t]).join(", "));
  const price = formatPriceRange(need.priceMinCents, need.priceMaxCents);
  if (price) lines.push(price);
  const size = [
    need.minBeds != null ? `${need.minBeds}+ beds` : null,
    need.minBaths != null ? `${need.minBaths}+ baths` : null,
    need.minSqft != null ? `${need.minSqft.toLocaleString("en-US")}+ sq ft` : null,
  ].filter(Boolean);
  if (size.length) lines.push(size.join(" · "));
  const when = [need.targetDate ? `Target ${formatTarget(need.targetDate)}` : null, need.timelineNote].filter(Boolean);
  if (when.length) lines.push(when.join(" · "));
  return { headline: need.kind === "other" && need.kindOther?.trim() ? `Other: ${need.kindOther}` : NEED_KIND_LABELS[need.kind], lines };
}

export interface NeedReadDetail {
  label: string;
  values: string[];
}

/** Requirements omitted from the compact line remain readable, even without edit permission. */
export function needReadDetails(need: NeedView): NeedReadDetail[] {
  const details: NeedReadDetail[] = [];
  if (need.financing) details.push({ label: "Financing", values: [need.financing === "other" && need.financingOther?.trim() ? `Other: ${need.financingOther}` : NEED_FINANCING_LABELS[need.financing]] });
  if (need.mustHaves.length) details.push({ label: "Must-haves", values: [...need.mustHaves] });
  if (need.avoid.length) details.push({ label: "Avoid", values: [...need.avoid] });
  if (need.additionalRequirements?.trim()) details.push({ label: "Additional requirements", values: [need.additionalRequirements] });
  return details;
}
