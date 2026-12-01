"use client";

/**
 * Notifications — switch rows persisted to the personal workspace store.
 * Initial render is gated on a mounted flag so stored preferences never
 * cause a hydration mismatch.
 *
 * Nothing delivers these alerts yet: `notifications` is an unbacked
 * subsystem. Outside the labelled sample mode the section says so instead of
 * offering switches that look like they control a delivery.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { getPersonalStorage, personalStoragePhase, subscribePersonalStorage } from "@/lib/workspaces/personal-storage";
import { SubsystemNotConnected, useSubsystem } from "@/components/common/subsystem-state";
import { SampleDataNotice } from "@/components/listings/sample-data-notice";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";

const STORAGE_KEY = "notifications";

type NotificationKey =
  | "dealMilestones"
  | "documentStatus"
  | "newLeads"
  | "marketDigest"
  | "weeklySummary";

type NotificationPrefs = Record<NotificationKey, boolean>;

const DEFAULTS: NotificationPrefs = {
  dealMilestones: true,
  documentStatus: true,
  newLeads: true,
  marketDigest: true,
  weeklySummary: true,
};

const ROWS: { key: NotificationKey; label: string; description: string }[] = [
  {
    key: "dealMilestones",
    label: "Deal milestones",
    description: "When a transaction reaches or misses a milestone.",
  },
  {
    key: "documentStatus",
    label: "Document status changes",
    description: "When a document is signed, executed, or flagged missing.",
  },
  {
    key: "newLeads",
    label: "New leads",
    description: "When a lead is created or assigned to you.",
  },
  {
    key: "marketDigest",
    label: "Market pulse digest",
    description: "A daily summary of price moves and comps in your markets.",
  },
  {
    key: "weeklySummary",
    label: "Weekly production summary",
    description: "Your team's volume and closings, delivered Monday morning.",
  },
];

function readStored(): NotificationPrefs {
  try {
    const raw = getPersonalStorage().getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<Record<string, unknown>>;
    const next = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS) as NotificationKey[]) {
      if (typeof parsed[key] === "boolean") next[key] = parsed[key] as boolean;
    }
    return next;
  } catch {
    return DEFAULTS;
  }
}

export function NotificationsSection() {
  const { loading, state } = useSubsystem("notifications");

  if (loading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Notifications</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {ROWS.map(({ key }) => (
            <Skeleton key={key} className="h-11 w-full" />
          ))}
        </CardContent>
      </Card>
    );
  }
  if (state !== "sample") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Notifications</CardTitle>
        </CardHeader>
        <CardContent>
          <SubsystemNotConnected subsystem="notifications" />
        </CardContent>
      </Card>
    );
  }
  return <NotificationPreferences />;
}

/** Explicit sample mode only: the switches save, and the notice says nothing is sent. */
function NotificationPreferences() {
  const [prefs, setPrefs] = useState<NotificationPrefs>(DEFAULTS);
  const [mounted, setMounted] = useState(false);
  // The app now renders before the account's preferences arrive. Reading
  // earlier would show defaults and a later toggle would overwrite the saved
  // set, so the switches wait until the stored values are in.
  const phase = useSyncExternalStore(subscribePersonalStorage, personalStoragePhase, () => "loading" as const);
  const loaded = phase === "ready" || phase === "saving";

  useEffect(() => {
    if (!loaded || mounted) return;
    setPrefs(readStored());
    setMounted(true);
  }, [loaded, mounted]);

  useEffect(() => {
    if (!mounted) return;
    try {
      // Opening the tab is not a change; only a real toggle is saved.
      if (JSON.stringify(prefs) === JSON.stringify(readStored())) return;
      getPersonalStorage().setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Storage unavailable — preferences hold for this visit only.
    }
  }, [prefs, mounted]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Notifications</CardTitle>
        <CardDescription>
          Choose what reaches you. Preferences are saved to your account.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <SampleDataNotice subject="No notification service is connected, so nothing is delivered. These switches only save your preferences." />
        {mounted ? (
          <div className="divide-y divide-border">
            {ROWS.map(({ key, label, description }) => (
              <div
                key={key}
                className="flex items-start justify-between gap-6 py-4 first:pt-0 last:pb-0"
              >
                <div className="space-y-1">
                  <Label htmlFor={`notify-${key}`}>{label}</Label>
                  <p className="text-[13px] text-muted-foreground">{description}</p>
                </div>
                <Switch
                  id={`notify-${key}`}
                  checked={prefs[key]}
                  onCheckedChange={(checked) =>
                    setPrefs((prev) => ({ ...prev, [key]: checked }))
                  }
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-4">
            {ROWS.map(({ key }) => (
              <Skeleton key={key} className="h-11 w-full" />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
