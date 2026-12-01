/**
 * Shared listing metadata: labels, filter options, and the filter-row state
 * shape used by the Listings index. Lives with the listings components so the
 * data layer stays untouched.
 */
import type {
  Listing,
  ListingFilters,
  ListingSortKey,
  ListingStatus,
  PropertyType,
  SortDirection,
} from "@/lib/data/types";
import { isCalendarDay } from "@/lib/metrics/business-day";
import { parseListingQuery } from "@/lib/mls/query";
import { formatDate } from "@/lib/utils";

export const PROPERTY_TYPE_LABELS: Record<PropertyType, string> = {
  singleFamily: "Single family",
  condo: "Condo",
  townhouse: "Townhouse",
  multiFamily: "Multi family",
  land: "Land",
  other: "Other",
};

export const PROPERTY_TYPE_OPTIONS = (
  Object.keys(PROPERTY_TYPE_LABELS) as PropertyType[]
).map((value) => ({ value, label: PROPERTY_TYPE_LABELS[value] }));

export const LISTING_STATUS_LABELS: Record<ListingStatus, string> = {
  active: "Active",
  comingSoon: "Coming soon",
  pending: "Pending",
  underContract: "Under contract",
  closed: "Closed",
  expired: "Expired",
  withdrawn: "Withdrawn",
  hold: "On hold",
};

export const LISTING_STATUS_OPTIONS = (
  Object.keys(LISTING_STATUS_LABELS) as ListingStatus[]
).map((value) => ({ value, label: LISTING_STATUS_LABELS[value] }));

/** The five markets in the mock MLS data. */
export const LISTING_CITIES = [
  "Fort Lauderdale",
  "Wilton Manors",
  "Oakland Park",
  "Pompano Beach",
  "Hollywood",
];

export const PRICE_STEPS: { value: number; label: string }[] = [
  { value: 500_000, label: "$500k" },
  { value: 750_000, label: "$750k" },
  { value: 1_000_000, label: "$1M" },
  { value: 1_500_000, label: "$1.5M" },
  { value: 2_000_000, label: "$2M" },
  { value: 3_000_000, label: "$3M" },
  { value: 5_000_000, label: "$5M" },
];

export const MIN_BEDS_OPTIONS: { value: string; label: string }[] = [
  { value: "any", label: "Any beds" },
  { value: "2", label: "2+ beds" },
  { value: "3", label: "3+ beds" },
  { value: "4", label: "4+ beds" },
  { value: "5", label: "5+ beds" },
];

export const PRICE_EVENT_LABELS: Record<
  Listing["priceHistory"][number]["kind"],
  string
> = {
  listed: "Listed",
  reduced: "Reduced",
  increased: "Increased",
  closed: "Closed",
};

/**
 * A listing date as "Nov 14, 2026". MLS dates are calendar days
 * (`2026-11-14`) and read as that day in every timezone; a timestamp (sample
 * rows) is shown in the viewer's own day, as before.
 */
export function formatListingDate(value: string | undefined): string {
  if (!value) return "—";
  if (!isCalendarDay(value)) return formatDate(value);
  return new Date(`${value}T12:00:00.000Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export const LISTINGS_PAGE_SIZE = 12;

// ---------------------------------------------------------------------------
// Filter-row state

export interface ListingFilterState {
  status: "all" | ListingStatus;
  propertyType: "all" | PropertyType;
  city: "all" | string;
  minBeds: "any" | "2" | "3" | "4" | "5";
  /** Sentinel "any" or a numeric string from PRICE_STEPS. */
  minPrice: string;
  maxPrice: string;
  query: string;
}

/**
 * Active by default. The MLS keeps every record it has ever held — on
 * `miamire` "All statuses" is roughly 770,000 rows of closed, expired and
 * withdrawn history against about 48,000 active listings — so an unfiltered
 * default would open the screen on history. Every other status stays one
 * choice away, including "All statuses".
 */
export const DEFAULT_LISTING_FILTER_STATE: ListingFilterState = {
  status: "active",
  propertyType: "all",
  city: "all",
  minBeds: "any",
  minPrice: "any",
  maxPrice: "any",
  query: "",
};

export function isListingFilterStateDefault(state: ListingFilterState): boolean {
  return (
    state.status === DEFAULT_LISTING_FILTER_STATE.status &&
    state.propertyType === "all" &&
    state.city === "all" &&
    state.minBeds === "any" &&
    state.minPrice === "any" &&
    state.maxPrice === "any" &&
    state.query.trim() === ""
  );
}

/** Map the filter-row state (plus the debounced query) to the adapter shape. */
export function toListingFilters(
  state: ListingFilterState,
  query: string
): ListingFilters {
  const trimmed = query.trim();
  return {
    status: state.status === "all" ? undefined : [state.status],
    propertyType:
      state.propertyType === "all" ? undefined : [state.propertyType],
    city: state.city === "all" ? undefined : [state.city],
    minBeds: state.minBeds === "any" ? undefined : Number(state.minBeds),
    minPrice: state.minPrice === "any" ? undefined : Number(state.minPrice),
    maxPrice: state.maxPrice === "any" ? undefined : Number(state.maxPrice),
    query: trimmed === "" ? undefined : trimmed,
  };
}

// ---------------------------------------------------------------------------
// URL state

/**
 * What the index writes to `/listings?…` so a refresh, the back button and
 * "Back to listings" land on the same view. The search text is included: it
 * is an address or MLS number, and every search already sends it to
 * `/api/listings?q=`.
 */
export interface ListingUrlState {
  filters: ListingFilterState;
  view: "grid" | "table";
  page: number;
  sortKey: ListingSortKey;
  sortDirection: SortDirection;
}

function pick<T extends string>(raw: string | null, allowed: readonly T[], fallback: T): T {
  return raw !== null && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

/** Read the URL; anything absent or not offered by the filter row is the default. */
export function readListingUrlState(params: URLSearchParams): ListingUrlState {
  const d = DEFAULT_LISTING_FILTER_STATE;
  const prices = ["any", ...PRICE_STEPS.map((step) => String(step.value))];
  const query = parseListingQuery(params);
  return {
    filters: {
      status: pick<ListingFilterState["status"]>(params.get("status"), ["all", ...(Object.keys(LISTING_STATUS_LABELS) as ListingStatus[])], d.status),
      propertyType: pick<ListingFilterState["propertyType"]>(params.get("propertyType"), ["all", ...(Object.keys(PROPERTY_TYPE_LABELS) as PropertyType[])], d.propertyType),
      city: pick(params.get("city"), ["all", ...LISTING_CITIES], d.city),
      minBeds: pick(params.get("minBeds"), MIN_BEDS_OPTIONS.map((o) => o.value as ListingFilterState["minBeds"]), d.minBeds),
      minPrice: pick(params.get("minPrice"), prices, d.minPrice),
      maxPrice: pick(params.get("maxPrice"), prices, d.maxPrice),
      query: query.query ?? "",
    },
    view: pick(params.get("view"), ["grid", "table"] as const, "grid"),
    page: query.page,
    sortKey: query.sortKey,
    sortDirection: query.sortDirection,
  };
}

/** Write the state over `base` (which keeps `office`), omitting defaults. */
export function writeListingUrlState(state: ListingUrlState, base?: URLSearchParams): URLSearchParams {
  const p = new URLSearchParams(base);
  const d = DEFAULT_LISTING_FILTER_STATE;
  const set = (key: string, value: string, fallback: string) =>
    value === fallback ? p.delete(key) : p.set(key, value);
  set("status", state.filters.status, d.status);
  set("propertyType", state.filters.propertyType, d.propertyType);
  set("city", state.filters.city, d.city);
  set("minBeds", state.filters.minBeds, d.minBeds);
  set("minPrice", state.filters.minPrice, d.minPrice);
  set("maxPrice", state.filters.maxPrice, d.maxPrice);
  set("q", state.filters.query.trim(), "");
  set("view", state.view, "grid");
  set("page", String(state.page), "1");
  set("sort", state.sortKey, "listedDate");
  set("dir", state.sortDirection, "desc");
  return p;
}

const RETURN_KEY = "fortmark:listings-return";

/** Remember the index URL for the detail page's "Back to listings". */
export function rememberListingsHref(href: string): void {
  try {
    window.sessionStorage.setItem(RETURN_KEY, href);
  } catch {
    // Storage blocked: Back to listings falls back to the bare index.
  }
}

/** The index URL last seen in this tab, or the bare index. */
export function listingsReturnHref(): string {
  try {
    const href = window.sessionStorage.getItem(RETURN_KEY);
    if (href && /^\/listings(\?|$)/.test(href)) return href;
  } catch {
    // Storage blocked.
  }
  return "/listings";
}

// ---------------------------------------------------------------------------
// Display helpers

const wholeNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** 2,450 */
export function formatSqft(value: number): string {
  return wholeNumber.format(value);
}

/** "4 bd · 3 ba · 2,450 sqft" — falls back sensibly for land. */
export function specLine(listing: Listing): string {
  const parts: string[] = [];
  if (listing.beds > 0) parts.push(`${listing.beds} bd`);
  if (listing.baths > 0) parts.push(`${listing.baths} ba`);
  if (listing.sqft > 0) parts.push(`${formatSqft(listing.sqft)} sqft`);
  if (parts.length === 0) {
    return listing.lotSqft
      ? `${formatSqft(listing.lotSqft)} sqft lot`
      : PROPERTY_TYPE_LABELS[listing.propertyType];
  }
  return parts.join(" · ");
}

/** $/sqft off the list price; em dash when sqft is unknown or zero. */
export function pricePerSqft(listing: Listing): number | undefined {
  if (listing.sqft <= 0) return undefined;
  return listing.listPrice / listing.sqft;
}
