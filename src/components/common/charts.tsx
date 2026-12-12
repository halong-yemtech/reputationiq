"use client";

import { ChartColumnIcon, TableIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import { SERIES_COLORS } from "@/lib/chart-colors";
import { formatAudCents } from "@/lib/money";
import { cn } from "@/lib/utils";

/*
 * Dashboard charts. Series colours come from the validated --viz-* palette in
 * a fixed order (never cycled); text uses the theme's text tokens; grids are
 * hairlines; every chart has a hover tooltip, a legend when it shows two or
 * more series, and a table view with the exact values.
 */

export type ChartFormat = "count" | "aud_cents" | "percent";


export function formatChartValue(format: ChartFormat, v: number): string {
  if (format === "aud_cents") return formatAudCents(Math.round(v));
  if (format === "percent") return `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;
  return Math.round(v).toLocaleString("en-AU");
}

function axisValue(format: ChartFormat, v: number): string {
  if (format === "aud_cents") {
    const d = v / 100;
    if (Math.abs(d) >= 1_000_000) return `$${(d / 1_000_000).toFixed(1)}M`;
    if (Math.abs(d) >= 1_000) return `$${Math.round(d / 1000)}K`;
    return `$${Math.round(d)}`;
  }
  if (format === "percent") return `${Math.round(v * 100)}%`;
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 10_000) return `${Math.round(v / 1000)}K`;
  return Math.round(v).toLocaleString("en-AU");
}

const dayLabel = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
const TICK = { fill: "var(--foreground-lighter)", fontSize: 11 };

/** Card with a title, an optional legend and a Chart / Table switch. */
export function ChartCard({
  title,
  description,
  legend,
  table,
  actions,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  legend?: { label: string; color: string }[];
  table?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <section className={cn("flex flex-col rounded-xl border bg-card shadow-card", className)} aria-label={title}>
      <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          {description ? <p className="text-xs text-foreground-lighter">{description}</p> : null}
        </div>
        <div className="flex items-center gap-1">
          {actions}
          {table ? (
            <div className="flex rounded-md border p-0.5" role="group" aria-label="View">
              <Button
                variant={view === "chart" ? "secondary" : "ghost"}
                size="icon-xs"
                onClick={() => setView("chart")}
                aria-pressed={view === "chart"}
                aria-label="Show chart"
              >
                <ChartColumnIcon />
              </Button>
              <Button
                variant={view === "table" ? "secondary" : "ghost"}
                size="icon-xs"
                onClick={() => setView("table")}
                aria-pressed={view === "table"}
                aria-label="Show table"
              >
                <TableIcon />
              </Button>
            </div>
          ) : null}
        </div>
      </header>
      {legend && legend.length > 1 && view === "chart" ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 px-5 pt-3 text-xs text-foreground-light">
          {legend.map((l) => (
            <li key={l.label} className="flex items-center gap-1.5">
              <span className="inline-block size-2.5 rounded-sm" style={{ background: l.color }} aria-hidden />
              {l.label}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex-1 px-3 pt-3 pb-4">
        {view === "chart" ? children : <div className="scrollbar-thin max-h-80 overflow-auto px-2">{table}</div>}
      </div>
    </section>
  );
}

function TooltipBox({ title, lines }: { title?: string; lines: { label: string; value: string; color?: string }[] }) {
  return (
    <div className="min-w-36 rounded-lg border border-border-strong bg-popover px-3 py-2 text-xs shadow-raised">
      {title ? <div className="mb-1 font-medium text-foreground">{title}</div> : null}
      {lines.map((l) => (
        <div key={l.label} className="flex items-center gap-2 py-0.5 text-foreground-light">
          {l.color ? <span className="inline-block size-2 rounded-full" style={{ background: l.color }} aria-hidden /> : null}
          <span>{l.label}</span>
          <span className="ml-auto pl-3 font-medium text-foreground tabular-nums">{l.value}</span>
        </div>
      ))}
    </div>
  );
}

export interface TrendSeries {
  key: string;
  label: string;
  /** Index into the fixed palette. */
  slot?: number;
}

/** Daily values over time, as areas (overlaid) or bars (grouped). One unit per chart: never two axes. */
export function TrendChart({
  data,
  series,
  format = "count",
  kind = "area",
  height = 240,
}: {
  data: Record<string, string | number>[];
  series: TrendSeries[];
  format?: ChartFormat;
  kind?: "area" | "bar";
  height?: number;
}) {
  const color = (s: TrendSeries, i: number) => SERIES_COLORS[(s.slot ?? i) % SERIES_COLORS.length]!;
  const tooltip = (
    <Tooltip
      cursor={kind === "bar" ? { fill: "var(--surface-200)" } : { stroke: "var(--border-strong)", strokeWidth: 1 }}
      content={({ active, payload, label }) =>
        active && payload?.length ? (
          <TooltipBox
            title={dayLabel(String(label))}
            lines={series.map((s, i) => ({
              label: s.label,
              value: formatChartValue(format, Number(payload.find((p) => p.dataKey === s.key)?.value ?? 0)),
              color: color(s, i),
            }))}
          />
        ) : null
      }
    />
  );
  const axes = (
    <>
      <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="0" />
      <XAxis
        dataKey="date"
        tickFormatter={dayLabel}
        tick={TICK}
        tickLine={false}
        axisLine={{ stroke: "var(--border-strong)" }}
        minTickGap={24}
      />
      <YAxis tickFormatter={(v: number) => axisValue(format, v)} tick={TICK} tickLine={false} axisLine={false} width={52} allowDecimals={false} />
    </>
  );
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        {kind === "bar" ? (
          <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="20%">
            {axes}
            {tooltip}
            {series.map((s, i) => (
              <Bar key={s.key} dataKey={s.key} name={s.label} fill={color(s, i)} radius={[4, 4, 0, 0]} maxBarSize={18} isAnimationActive={false} />
            ))}
          </BarChart>
        ) : (
          <AreaChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <defs>
              {series.map((s, i) => (
                <linearGradient key={s.key} id={`fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color(s, i)} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={color(s, i)} stopOpacity={0.02} />
                </linearGradient>
              ))}
            </defs>
            {axes}
            {tooltip}
            {series.map((s, i) => (
              <Area
                key={s.key}
                type="monotone"
                dataKey={s.key}
                name={s.label}
                stroke={color(s, i)}
                strokeWidth={2}
                fill={`url(#fill-${s.key})`}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                isAnimationActive={false}
              />
            ))}
          </AreaChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

/** Tiny trend line for a stat card (one series, no axes). */
export function Sparkline({ values, slot = 0 }: { values: number[]; slot?: number }) {
  const data = values.map((v, i) => ({ i, v }));
  const stroke = SERIES_COLORS[slot % SERIES_COLORS.length]!;
  if (values.every((v) => v === 0)) return null;
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
        <defs>
          <linearGradient id={`spark-${slot}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity={0.3} />
            <stop offset="100%" stopColor={stroke} stopOpacity={0} />
          </linearGradient>
        </defs>
        <Area type="monotone" dataKey="v" stroke={stroke} strokeWidth={1.75} fill={`url(#spark-${slot})`} dot={false} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** Horizontal bars for a breakdown (statuses, stages): label, bar and value on every row. */
export function BarList({
  items,
  format = "count",
  slot = 0,
  empty = "Nothing to show yet.",
}: {
  items: { label: string; value: number; hint?: string }[];
  format?: ChartFormat;
  slot?: number;
  empty?: string;
}) {
  const max = Math.max(...items.map((i) => i.value), 0);
  if (items.length === 0 || max === 0) return <p className="px-2 py-8 text-center text-sm text-foreground-lighter">{empty}</p>;
  const fill = SERIES_COLORS[slot % SERIES_COLORS.length]!;
  return (
    <ul className="space-y-2.5 px-2">
      {items.map((item) => (
        <li key={item.label} className="group/bar" title={`${item.label}: ${formatChartValue(format, item.value)}`}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-[13px]">
            <span className="truncate text-foreground-light">{item.label}</span>
            <span className="shrink-0 font-medium text-foreground tabular-nums">
              {formatChartValue(format, item.value)}
              {item.hint ? <span className="ml-1.5 font-normal text-foreground-lighter">{item.hint}</span> : null}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-surface-200">
            <div
              className="h-full rounded-full transition-[width] duration-500 group-hover/bar:opacity-85"
              style={{ width: `${Math.max(2, (item.value / max) * 100)}%`, background: fill }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Share of a whole: donut with the total in the middle and a labelled legend with values. */
export function DonutChart({
  items,
  format = "count",
  centerLabel,
  size = 168,
}: {
  items: { label: string; value: number }[];
  format?: ChartFormat;
  centerLabel: string;
  size?: number;
}) {
  // At most six slices in the fixed order; the rest fold into "Other".
  const sorted = [...items].filter((i) => i.value > 0).sort((a, b) => b.value - a.value);
  const slices = sorted.length > 6 ? [...sorted.slice(0, 5), { label: "Other", value: sorted.slice(5).reduce((s, i) => s + i.value, 0) }] : sorted;
  const total = slices.reduce((s, i) => s + i.value, 0);
  if (total === 0) return <p className="px-2 py-8 text-center text-sm text-foreground-lighter">Nothing to show yet.</p>;
  return (
    <div className="flex flex-col items-center gap-5 px-2 sm:flex-row sm:items-center">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Tooltip
              content={({ active, payload }) =>
                active && payload?.length ? (
                  <TooltipBox
                    lines={[
                      {
                        label: String(payload[0]!.name),
                        value: `${formatChartValue(format, Number(payload[0]!.value))} · ${Math.round((Number(payload[0]!.value) / total) * 100)}%`,
                        color: String(payload[0]!.payload?.fill ?? ""),
                      },
                    ]}
                  />
                ) : null
              }
            />
            <Pie
              data={slices.map((s, i) => ({ ...s, fill: SERIES_COLORS[i]! }))}
              dataKey="value"
              nameKey="label"
              innerRadius="68%"
              outerRadius="100%"
              paddingAngle={slices.length > 1 ? 2 : 0}
              stroke="var(--card)"
              strokeWidth={2}
              isAnimationActive={false}
            >
              {slices.map((s, i) => (
                <Cell key={s.label} fill={SERIES_COLORS[i]} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-xl font-semibold text-foreground tabular-nums">{formatChartValue(format, total)}</span>
          <span className="text-[11px] text-foreground-lighter">{centerLabel}</span>
        </div>
      </div>
      <ul className="w-full min-w-0 flex-1 space-y-1.5 text-[13px]">
        {slices.map((s, i) => (
          <li key={s.label} className="flex items-center gap-2">
            <span className="inline-block size-2.5 shrink-0 rounded-sm" style={{ background: SERIES_COLORS[i] }} aria-hidden />
            <span className="truncate text-foreground-light">{s.label}</span>
            <span className="ml-auto shrink-0 font-medium text-foreground tabular-nums">{formatChartValue(format, s.value)}</span>
            <span className="w-9 shrink-0 text-right text-xs text-foreground-lighter tabular-nums">{Math.round((s.value / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
