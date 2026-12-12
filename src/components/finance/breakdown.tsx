import type { ReactNode } from "react";
import { SERIES_COLORS } from "@/lib/chart-colors";
import { formatMoney, type MoneyUnit } from "./format";

/**
 * Horizontal bars for a money breakdown (cost by category, receivables by
 * age): label, bar and exact amount on every row, in the given order. Like
 * BarList in components/common/charts.tsx, but for either money unit (costs
 * are micro-dollars, which BarList cannot show to the fraction of a cent).
 */
export function MoneyBarList({
  items,
  unit,
  slot = 0,
  empty = "Nothing to show yet.",
}: {
  items: { key: string; label: ReactNode; value: number; hint?: ReactNode }[];
  unit: MoneyUnit;
  slot?: number;
  empty?: string;
}) {
  const max = Math.max(...items.map((i) => i.value), 0);
  if (items.length === 0 || max === 0) return <p className="px-2 py-8 text-center text-sm text-foreground-lighter">{empty}</p>;
  const total = items.reduce((s, i) => s + Math.max(i.value, 0), 0);
  const fill = SERIES_COLORS[slot % SERIES_COLORS.length]!;
  return (
    <ul className="space-y-3 px-2">
      {items.map((item) => (
        <li key={item.key} className="group/bar">
          <div className="mb-1 flex items-baseline justify-between gap-3 text-[13px]">
            <span className="flex min-w-0 items-center gap-1.5 truncate text-foreground-light">{item.label}</span>
            <span className="shrink-0 font-medium text-foreground tabular-nums">
              {formatMoney(unit, item.value)}
              <span className="ml-1.5 font-normal text-foreground-lighter">
                {total > 0 ? `${Math.round((Math.max(item.value, 0) / total) * 100)}%` : ""}
              </span>
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-surface-200" aria-hidden>
            <div
              className="h-full rounded-full transition-[width] duration-500 group-hover/bar:opacity-85"
              style={{ width: `${item.value > 0 ? Math.max(2, (item.value / max) * 100) : 0}%`, background: fill }}
            />
          </div>
          {item.hint ? <div className="mt-1 text-xs text-foreground-lighter">{item.hint}</div> : null}
        </li>
      ))}
    </ul>
  );
}
