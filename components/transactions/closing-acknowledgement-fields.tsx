"use client";

import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { CLOSE_ACKNOWLEDGEMENT_TEXT } from "@/lib/transactions/close-acknowledgement";

export function ClosingAcknowledgementFields({ checked, onChange, disabled }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
}) {
  const [readToEnd, setReadToEnd] = useState(false);

  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold">Review mock closing acknowledgement</p>
      <div
        tabIndex={0}
        role="region"
        aria-label="Mock closing acknowledgement"
        className="h-48 space-y-5 overflow-y-auto overscroll-contain rounded-panel border border-border bg-tint p-4 text-sm leading-relaxed"
        onScroll={event => {
          const node = event.currentTarget;
          if (node.scrollTop + node.clientHeight >= node.scrollHeight - 4) setReadToEnd(true);
        }}
      >
        {CLOSE_ACKNOWLEDGEMENT_TEXT.map((paragraph, index) => (
          <p key={paragraph} className={index === 0 ? "font-semibold" : undefined}>{paragraph}</p>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{readToEnd ? "End of acknowledgement reached." : "Scroll to the end before acknowledging."}</p>
      <label className="flex items-start gap-3 text-sm leading-relaxed">
        <Checkbox checked={checked} disabled={!readToEnd || disabled} onCheckedChange={value => onChange(value === true)} />
        <span>I reviewed this mock acknowledgement and the required work recorded in this file.</span>
      </label>
    </div>
  );
}
