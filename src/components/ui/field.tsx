import { useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "@/lib/utils";

const control =
  "w-full rounded-md border border-line-strong bg-paper px-3 text-base text-ink placeholder:text-ink-3/80 transition-colors hover:border-ink-3 disabled:cursor-not-allowed disabled:bg-wash disabled:text-ink-3 aria-invalid:border-bad";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn(control, "h-10", className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea className={cn(control, "min-h-28 resize-y py-2 leading-relaxed", className)} {...props} />;
}

export function Select({ className, children, ...props }: ComponentProps<"select">) {
  return (
    <select
      className={cn(
        control,
        "h-10 appearance-none bg-[length:1rem] bg-[position:right_0.65rem_center] bg-no-repeat pr-9",
        // An inline chevron keeps the native control (and its accessibility) while matching the other fields.
        "bg-[url('data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2016%2016%22%20fill%3D%22none%22%20stroke%3D%22%235d6b7c%22%20stroke-width%3D%221.75%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22m4%206%204%204%204-4%22%2F%3E%3C%2Fsvg%3E')]",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export function Label({ className, ...props }: ComponentProps<"label">) {
  return <label className={cn("block text-sm font-semibold text-ink", className)} {...props} />;
}

/**
 * Label, control, hint and error as one unit.
 *
 * Pass the control as a function of the id — `{(id) => <Input id={id} />}` —
 * and the field generates a unique one. Hard-coded ids are a trap here: Next.js
 * keeps recently visited pages in the DOM (hidden), so two pages with an
 * `id="name"` would tie a label to the wrong page's input.
 */
export function Field({
  label,
  hint,
  error,
  aside,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** Right-aligned next to the label, e.g. a character counter. */
  aside?: ReactNode;
  className?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <Label htmlFor={id}>{label}</Label>
        {aside ? <span className="text-xs text-ink-3">{aside}</span> : null}
      </div>
      {children(id)}
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      ) : hint ? (
        <p className="text-sm text-ink-3">{hint}</p>
      ) : null}
    </div>
  );
}

export function Checkbox({ className, label, hint, ...props }: Omit<ComponentProps<"input">, "type"> & { label: ReactNode; hint?: ReactNode }) {
  return (
    <label className={cn("flex items-start gap-2.5", props.disabled ? "cursor-not-allowed text-ink-3" : "cursor-pointer", className)}>
      <input
        type="checkbox"
        className="mt-[3px] size-4 shrink-0 rounded-xs border-line-strong accent-ink disabled:cursor-not-allowed"
        {...props}
      />
      <span className="min-w-0">
        <span className="block text-base leading-snug">{label}</span>
        {hint ? <span className="mt-0.5 block text-sm text-ink-3">{hint}</span> : null}
      </span>
    </label>
  );
}
