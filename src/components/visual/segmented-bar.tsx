"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { formatChartValue, type ChartFormat } from "@/components/common/charts";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** One part of a whole, in a fixed order with a fixed colour (colour follows the series, never its rank). */
export interface BarSeries {
  key: string;
  label: string;
  /** A CSS colour, normally a token: var(--viz-n) or var(--rate-n). */
  color: string;
}

const share = (value: number, total: number) => {
  if (total <= 0) return "0%";
  const p = (value / total) * 100;
  return p > 0 && p < 1 ? "<1%" : `${Math.round(p)}%`;
};

/** Colour key with names (and totals when given); identity is never colour alone. */
export function SeriesLegend({
  series,
  values,
  format = "count",
  className,
}: {
  series: readonly BarSeries[];
  values?: Record<string, number>;
  format?: ChartFormat;
  className?: string;
}) {
  const total = values ? series.reduce((s, x) => s + (values[x.key] ?? 0), 0) : 0;
  return (
    <ul className={cn("flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs", className)}>
      {series.map((s) => (
        <li key={s.key} className="inline-flex items-center gap-1.5 text-foreground-light">
          <span aria-hidden className="size-2.5 shrink-0 rounded-[3px]" style={{ background: s.color }} />
          <span>{s.label}</span>
          {values ? (
            <span className="font-medium text-foreground tabular-nums">
              {formatChartValue(format, values[s.key] ?? 0)}
              <span className="ml-1 font-normal text-foreground-lighter">{share(values[s.key] ?? 0, total)}</span>
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Breakdown({ title, series, values, format }: { title: string; series: readonly BarSeries[]; values: Record<string, number>; format: ChartFormat }) {
  const total = series.reduce((s, x) => s + (values[x.key] ?? 0), 0);
  return (
    <div className="min-w-44">
      <p className="mb-1 font-medium text-foreground">{title}</p>
      {series.map((s) => (
        <div key={s.key} className="flex items-center gap-2 py-0.5 text-foreground-light">
          <span aria-hidden className="size-2 rounded-full" style={{ background: s.color }} />
          <span>{s.label}</span>
          <span className="ml-auto pl-3 font-medium text-foreground tabular-nums">
            {formatChartValue(format, values[s.key] ?? 0)}
            <span className="ml-1 font-normal text-foreground-lighter">{share(values[s.key] ?? 0, total)}</span>
          </span>
        </div>
      ))}
      <div className="mt-1 flex items-center border-t pt-1 text-foreground-light">
        <span>Total</span>
        <span className="ml-auto font-medium text-foreground tabular-nums">{formatChartValue(format, total)}</span>
      </div>
    </div>
  );
}

/** The bar itself: segments in series order with a 2px gap; empty segments are left out. */
function Segments({ series, values, height }: { series: readonly BarSeries[]; values: Record<string, number>; height: "sm" | "md" | "lg" }) {
  const total = series.reduce((s, x) => s + (values[x.key] ?? 0), 0);
  return (
    <div
      aria-hidden
      className={cn(
        "flex w-full gap-[2px] overflow-hidden rounded-full bg-surface-200",
        height === "sm" ? "h-2" : height === "md" ? "h-3" : "h-4",
      )}
    >
      {total > 0
        ? series.map((s) => {
            const v = values[s.key] ?? 0;
            if (v <= 0) return null;
            return <span key={s.key} className="h-full min-w-[3px] first:rounded-l-full last:rounded-r-full" style={{ flexGrow: v, flexBasis: 0, background: s.color }} />;
          })
        : null}
    </div>
  );
}

/** Text equivalent of one bar, for screen readers. */
function describe(title: string, series: readonly BarSeries[], values: Record<string, number>, format: ChartFormat): string {
  const total = series.reduce((s, x) => s + (values[x.key] ?? 0), 0);
  const parts = series.map((s) => `${s.label} ${formatChartValue(format, values[s.key] ?? 0)} (${share(values[s.key] ?? 0, total)})`);
  return `${title}: ${parts.join(", ")}; total ${formatChartValue(format, total)}`;
}

/**
 * A whole split into its parts as one 100% bar, with the legend (names,
 * values and shares) underneath and the full breakdown on hover or focus.
 */
export function SegmentedBar({
  series,
  values,
  label,
  format = "count",
  height = "md",
  legend = true,
  className,
}: {
  series: readonly BarSeries[];
  values: Record<string, number>;
  label: string;
  format?: ChartFormat;
  height?: "sm" | "md" | "lg";
  legend?: boolean;
  className?: string;
}) {
  return (
    <figure className={cn("space-y-2.5", className)}>
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            role="img"
            tabIndex={0}
            aria-label={describe(label, series, values, format)}
            className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Segments series={series} values={values} height={height} />
          </div>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="block">
          <Breakdown title={label} series={series} values={values} format={format} />
        </TooltipContent>
      </Tooltip>
      {legend ? <SeriesLegend series={series} values={values} format={format} /> : null}
    </figure>
  );
}

export interface DistributionRow {
  key: string;
  /** Row name as text (tooltip title and accessible label). */
  label: string;
  href?: string;
  values: Record<string, number>;
  /** Right-hand figure(s), e.g. the total or a key share. */
  aside?: ReactNode;
}

/**
 * Several wholes compared by their make-up: one 100% bar per row against a
 * shared legend, each row's numbers on hover or focus. Pair it with a table
 * view for exact values (see ChartCard).
 */
export function DistributionRows({
  series,
  rows,
  label,
  format = "count",
  asideHeader,
  legend = true,
  className,
}: {
  series: readonly BarSeries[];
  rows: readonly DistributionRow[];
  label: string;
  format?: ChartFormat;
  asideHeader?: string;
  /** Off when a legend is already shown next to it (e.g. under a total bar). */
  legend?: boolean;
  className?: string;
}) {
  return (
    <figure aria-label={label} className={cn("space-y-3", className)}>
      <div className="flex flex-wrap items-end justify-between gap-2 px-2">
        {legend ? <SeriesLegend series={series} /> : <span />}
        {asideHeader ? <span className="text-[11px] text-foreground-lighter">{asideHeader}</span> : null}
      </div>
      <ul className="space-y-0.5">
        {rows.map((row) => (
          <li
            key={row.key}
            className="grid grid-cols-[minmax(7rem,11rem)_1fr_auto] items-center gap-3 rounded-md px-2 py-1.5 transition-colors hover:bg-surface-75"
          >
            <span className="truncate text-[13px] text-foreground-light" title={row.label}>
              {row.href ? (
                <Link href={row.href} className="hover:text-brand-link hover:underline">
                  {row.label}
                </Link>
              ) : (
                row.label
              )}
            </span>
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  role="img"
                  tabIndex={0}
                  aria-label={describe(row.label, series, row.values, format)}
                  className="rounded-full py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <Segments series={series} values={row.values} height="md" />
                </div>
              </TooltipTrigger>
              <TooltipContent side="top" className="block">
                <Breakdown title={row.label} series={series} values={row.values} format={format} />
              </TooltipContent>
            </Tooltip>
            <span className="min-w-16 text-right text-xs font-medium text-foreground tabular-nums">{row.aside}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
