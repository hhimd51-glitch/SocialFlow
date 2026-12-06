"use client";

import { X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useActionError } from "@/components/app/use-action-error";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { LineBullet } from "@/components/ui/line-bullet";
import { addSlotsAction, removeSlotTimeAction, toggleSlotAction } from "@/lib/actions/queue";
import { WEEKDAYS, type ProviderId, type Weekday } from "@/lib/domain";
import { formatMinuteOfDay } from "@/lib/time";
import { cn } from "@/lib/utils";

export type QueueRow = {
  minuteOfDay: number;
  /** null: the time applies to every account. */
  accountId: string | null;
  /** Slot id per weekday (1–7), or null where that day has no slot. */
  days: Record<number, string | null>;
};

export type QueueAccount = { id: string; provider: ProviderId; name: string };

/**
 * The queue as a timetable: a row per posting time, a column per weekday.
 * Each cell is a switch — filled when a post goes out at that time on that day.
 */
export function QueueTable({
  slug,
  rows,
  accounts,
  canEdit,
}: {
  slug: string;
  rows: QueueRow[];
  accounts: QueueAccount[];
  canEdit: boolean;
}) {
  const { t } = useI18n();
  const errorText = useActionError("queue.errors");
  const [pending, startTransition] = useTransition();
  const accountById = new Map(accounts.map((account) => [account.id, account]));

  const run = (action: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    startTransition(async () => {
      const result = await action();
      if (!result.ok) toast.error(errorText(result));
    });

  return (
    // On a phone the audience moves under the time and the cells tighten, so the whole week fits without scrolling.
    <div className="overflow-x-auto">
      <table className="w-full border-collapse sm:min-w-[34rem]">
        <thead>
          <tr className="border-b border-line text-sm text-ink-2">
            <th scope="col" className="py-2 pr-1 pl-3 text-left font-semibold sm:px-4">
              {t("queue.time")}
            </th>
            <th scope="col" className="px-2 py-2 text-left font-semibold max-sm:hidden">
              {t("queue.account")}
            </th>
            {WEEKDAYS.map((day) => (
              <th key={day} scope="col" className="w-8 py-2 text-center font-semibold sm:w-11 sm:px-1">
                {t(`weekdays.short.d${day}`)}
              </th>
            ))}
            <th className="w-9 sm:w-11" />
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row) => {
            const time = formatMinuteOfDay(row.minuteOfDay);
            const account = row.accountId ? accountById.get(row.accountId) : null;
            return (
              <tr key={`${row.minuteOfDay}-${row.accountId ?? "all"}`}>
                <th scope="row" className="py-1.5 pr-1 pl-3 text-left font-normal sm:px-4">
                  <span className="numerals block text-[1.375rem] leading-none font-semibold sm:text-[1.625rem]">{time}</span>
                  <span className="mt-1 flex items-center gap-1 text-xs text-ink-3 sm:hidden">
                    {account ? (
                      <>
                        <LineBullet provider={account.provider} size="sm" />
                        <span className="max-w-16 truncate">{account.name}</span>
                      </>
                    ) : (
                      t("queue.allAccounts")
                    )}
                  </span>
                </th>
                <td className="px-2 py-1.5 max-sm:hidden">
                  {account ? (
                    <span className="flex items-center gap-2">
                      <LineBullet provider={account.provider} size="sm" />
                      <span className="truncate">{account.name}</span>
                    </span>
                  ) : (
                    <span className="text-ink-2">{t("queue.allAccounts")}</span>
                  )}
                </td>
                {WEEKDAYS.map((day) => {
                  const slotId = row.days[day] ?? null;
                  const label = t(slotId ? "queue.slotOn" : "queue.slotOff", { day: t(`weekdays.short.d${day}`), time });
                  return (
                    <td key={day} className="py-1.5 text-center sm:px-1">
                      <button
                        type="button"
                        aria-pressed={slotId !== null}
                        aria-label={label}
                        title={label}
                        disabled={!canEdit || pending}
                        onClick={() =>
                          run(() =>
                            toggleSlotAction(slug, {
                              minuteOfDay: row.minuteOfDay,
                              weekday: day,
                              accountId: row.accountId,
                              slotId,
                            }),
                          )
                        }
                        className="group mx-auto grid size-8 place-items-center rounded-md hover:bg-wash-2 disabled:cursor-default disabled:hover:bg-transparent sm:size-9"
                      >
                        <span
                          className={cn(
                            "size-4 rounded-full border-2 transition-colors",
                            slotId ? "border-ink bg-ink" : "border-line-strong group-hover:border-ink-3",
                          )}
                        />
                      </button>
                    </td>
                  );
                })}
                <td className="py-1.5 pr-1 text-right sm:pr-2">
                  {canEdit ? (
                    <button
                      type="button"
                      aria-label={t("queue.remove", { time })}
                      title={t("queue.remove", { time })}
                      disabled={pending}
                      onClick={() => run(() => removeSlotTimeAction(slug, row.minuteOfDay, row.accountId))}
                      className="grid size-8 place-items-center rounded-sm text-ink-3 hover:bg-bad-wash hover:text-bad"
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const EVERY_DAY: Weekday[] = [...WEEKDAYS];
const WORKDAYS: Weekday[] = [1, 2, 3, 4, 5];

export function AddSlotForm({ slug, accounts }: { slug: string; accounts: QueueAccount[] }) {
  const { t } = useI18n();
  const errorText = useActionError("queue.errors");
  const [time, setTime] = useState("12:00");
  const [days, setDays] = useState<Weekday[]>(EVERY_DAY);
  const [accountId, setAccountId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const same = (a: Weekday[], b: Weekday[]) => a.length === b.length && b.every((day) => a.includes(day));

  function add(times: string[], weekdays: Weekday[]) {
    setError(null);
    startTransition(async () => {
      let added = 0;
      for (const value of times) {
        const result = await addSlotsAction(slug, { time: value, weekdays, accountId: accountId || null });
        if (!result.ok) return setError(errorText(result));
        added += result.added;
      }
      if (added > 0) toast.success(t("queue.added", { count: added }));
      else toast(t("queue.exists"));
    });
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        add([time], days);
      }}
    >
      <div className="flex flex-wrap gap-x-4 gap-y-4">
        <Field label={t("queue.time")} className="w-32">
          {(id) => <Input id={id} type="time" required value={time} onChange={(event) => setTime(event.target.value)} />}
        </Field>
        {accounts.length > 0 ? (
          <Field label={t("queue.account")} className="min-w-52 flex-1 sm:max-w-xs">
            {(id) => (
              <Select id={id} value={accountId} onChange={(event) => setAccountId(event.target.value)}>
                <option value="">{t("queue.allAccounts")}</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
      </div>

      <fieldset>
        <legend className="text-sm font-semibold">{t("queue.days")}</legend>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex gap-1">
            {WEEKDAYS.map((day) => {
              const on = days.includes(day);
              return (
                <label
                  key={day}
                  className={cn(
                    "grid h-9 w-10 cursor-pointer place-items-center rounded-md border text-sm font-semibold transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink",
                    on ? "border-ink bg-ink text-paper" : "border-line-strong bg-paper text-ink-2 hover:bg-wash",
                  )}
                >
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={on}
                    onChange={() => setDays(on ? days.filter((d) => d !== day) : [...days, day])}
                  />
                  {t(`weekdays.short.d${day}`)}
                </label>
              );
            })}
          </div>
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" aria-pressed={same(days, EVERY_DAY)} onClick={() => setDays(EVERY_DAY)}>
              {t("weekdays.everyDay")}
            </Button>
            <Button size="sm" variant="ghost" aria-pressed={same(days, WORKDAYS)} onClick={() => setDays(WORKDAYS)}>
              {t("weekdays.weekdays")}
            </Button>
          </div>
        </div>
      </fieldset>

      {error ? (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <Button type="submit" variant="primary" disabled={pending}>
          {t("queue.add")}
        </Button>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-ink-3">{t("queue.presets")}:</span>
          <Button size="sm" disabled={pending} onClick={() => add(["09:00", "13:30", "19:00"], EVERY_DAY)}>
            {t("queue.preset3")}
          </Button>
          <Button size="sm" disabled={pending} onClick={() => add(["12:00"], EVERY_DAY)}>
            {t("queue.preset1")}
          </Button>
        </div>
      </div>
    </form>
  );
}
