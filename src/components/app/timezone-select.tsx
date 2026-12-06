"use client";

import { useState, useSyncExternalStore } from "react";
import { Select } from "@/components/ui/field";

const noop = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * A time zone picker. Without a stored value it starts on the browser's own
 * zone, read after hydration so the server-rendered markup still matches.
 */
export function TimezoneSelect({
  id,
  name,
  zones,
  defaultValue,
  invalid,
}: {
  id: string;
  name: string;
  zones: string[];
  defaultValue?: string;
  invalid?: boolean;
}) {
  const detected = useSyncExternalStore(noop, browserZone, () => "UTC");
  const [chosen, setChosen] = useState<string | null>(defaultValue ?? null);
  const value = chosen ?? (zones.includes(detected) ? detected : "UTC");

  return (
    <Select id={id} name={name} value={value} onChange={(e) => setChosen(e.target.value)} aria-invalid={invalid || undefined}>
      {zones.map((zone) => (
        <option key={zone} value={zone}>
          {zone.replaceAll("_", " ")}
        </option>
      ))}
    </Select>
  );
}
