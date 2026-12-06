"use client";

import { useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A small set of mutually exclusive choices, shown side by side. Radio semantics underneath. */
export function Segmented<T extends string>({
  name,
  value,
  onChange,
  options,
  label,
  className,
}: {
  /** Radio group name; generated when omitted, so two instances never share a group. */
  name?: string;
  value: T | undefined;
  onChange: (value: T) => void;
  options: { value: T; label: ReactNode; disabled?: boolean }[];
  /** Accessible name of the group. */
  label: string;
  className?: string;
}) {
  const generated = useId();
  const groupName = name ?? generated;
  return (
    <div role="radiogroup" aria-label={label} className={cn("inline-flex rounded-md border border-line-strong bg-paper p-0.5", className)}>
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <label
            key={option.value}
            className={cn(
              "relative flex h-8 items-center rounded-[5px] px-3 text-sm font-semibold transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink",
              checked ? "bg-ink text-paper" : "text-ink-2 hover:bg-wash",
              option.disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={groupName}
              value={option.value}
              checked={checked}
              disabled={option.disabled}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        );
      })}
    </div>
  );
}
