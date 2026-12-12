"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { SERIES_COLORS } from "@/lib/chart-colors";
import { formatIsoDate, formatMoney, formatMonth, formatShortDay, formatShortMonth, moneyAxisLabel, type MoneyUnit } from "./format";

/*
 * Money over time for the finance pages, styled like the dashboard charts
 * (components/common/charts.tsx): fixed palette order, hairline grid, theme
 * text tokens, a tooltip with exact amounts. One unit per chart, never two
 * axes. Sits inside a ChartCard, which supplies the legend and table view.
 */

const TICK = { fill: "var(--foreground-lighter)", fontSize: 11 };

export interface MoneySeries {
  key: string;
  label: string;
  /** Index into the fixed palette. */
  slot?: number;
}

/** Columns per day or month; each row has a `period` (ISO date) and one number per series. */
export function MoneyColumnsChart({
  data,
  series,
  unit,
  period,
  height = 260,
}: {
  data: Record<string, string | number>[];
  series: MoneySeries[];
  unit: MoneyUnit;
  period: "day" | "month";
  height?: number;
}) {
  const color = (s: MoneySeries, i: number) => SERIES_COLORS[(s.slot ?? i) % SERIES_COLORS.length]!;
  const tick = period === "month" ? formatShortMonth : formatShortDay;
  const title = period === "month" ? formatMonth : formatIsoDate;
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="20%">
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="0" />
          <XAxis
            dataKey="period"
            tickFormatter={(v: string) => tick(String(v))}
            tick={TICK}
            tickLine={false}
            axisLine={{ stroke: "var(--border-strong)" }}
            minTickGap={16}
          />
          <YAxis tickFormatter={(v: number) => moneyAxisLabel(unit, v)} tick={TICK} tickLine={false} axisLine={false} width={56} />
          <Tooltip
            cursor={{ fill: "var(--surface-200)" }}
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <div className="min-w-40 rounded-lg border border-border-strong bg-popover px-3 py-2 text-xs shadow-raised">
                  <div className="mb-1 font-medium text-foreground">{title(String(label))}</div>
                  {series.map((s, i) => (
                    <div key={s.key} className="flex items-center gap-2 py-0.5 text-foreground-light">
                      <span className="inline-block size-2 rounded-full" style={{ background: color(s, i) }} aria-hidden />
                      <span>{s.label}</span>
                      <span className="ml-auto pl-3 font-medium text-foreground tabular-nums">
                        {formatMoney(unit, Number(payload.find((p) => p.dataKey === s.key)?.value ?? 0))}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null
            }
          />
          {series.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              fill={color(s, i)}
              radius={[4, 4, 0, 0]}
              maxBarSize={period === "month" ? 24 : 18}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
