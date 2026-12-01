"use client";

import { create } from "zustand";
import { format } from "date-fns";
import { DateRange, DateRangePreset } from "@/lib/data/types";
import { now, rangeFromPreset } from "@/lib/dates";
import { businessDayKey } from "@/lib/metrics/business-day";

/**
 * The global reporting period. The top-bar selector writes here; every
 * widget and adapter call on the page reads from here, so changing the
 * period re-filters the whole view.
 */
interface DateRangeState {
  preset: DateRangePreset;
  range: DateRange;
  /**
   * The local calendar day and the business day the range was computed on.
   * When either moves, the range (and anything keyed on "today") is stale.
   */
  day: string;
  setPreset: (preset: DateRangePreset) => void;
  /** Recompute the range if the day has turned since it was taken. */
  refresh: () => void;
}

function dayStamp(at: Date = now()): string {
  return `${format(at, "yyyy-MM-dd")}/${businessDayKey(at)}`;
}

export const useDateRange = create<DateRangeState>((set, get) => ({
  preset: "month",
  range: rangeFromPreset("month"),
  day: dayStamp(),
  setPreset: (preset) => set({ preset, range: rangeFromPreset(preset), day: dayStamp() }),
  refresh: () => {
    const day = dayStamp();
    if (day !== get().day) set({ day, range: rangeFromPreset(get().preset) });
  },
}));

// A tab left open across midnight must not keep reporting yesterday's period.
// Checked when the person comes back to the tab, and once a minute while they
// are looking at it — the same rhythm the calendar uses for its "today".
if (typeof window !== "undefined") {
  const refresh = () => useDateRange.getState().refresh();
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refresh();
  });
  window.setInterval(() => {
    if (document.visibilityState === "visible") refresh();
  }, 60_000);
}
